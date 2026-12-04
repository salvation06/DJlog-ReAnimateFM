//! reanimate-feed — stream real-time 48 kHz stereo PCM into the ReAnimate FM pipe
//! without a DAW, using the same ring buffer + pipe writer as the CLAP plugin.
//!
//! Usage:
//!   reanimate-feed [--mock] [--pipe <path>]          120 BPM test signal (default)
//!   reanimate-feed --wav <file.wav> [--pipe <path>]  loop a 16-bit PCM WAV
//!   reanimate-feed --device [name-substring]         live capture via WASAPI (cpal)
//!   reanimate-feed --list-devices

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use reanimate_capture::{
    f32_to_i16, spawn_writer, FrameAccumulator, MockAudioSource, SpscProducer, SpscRingBuffer,
    FRAME_PAIRS, PIPE_PATH, SAMPLE_RATE,
};

enum Mode {
    Mock,
    Wav(String),
    Device(Option<String>),
    ListDevices,
}

struct Args {
    mode: Mode,
    pipe: String,
}

const USAGE: &str = "usage: reanimate-feed [--mock | --wav <file> | --device [name] | --list-devices] [--pipe <path>]";

fn parse_args() -> Result<Args, String> {
    let mut mode = Mode::Mock;
    let mut pipe = PIPE_PATH.to_string();
    let mut it = std::env::args().skip(1).peekable();
    while let Some(a) = it.next() {
        match a.as_str() {
            "--mock" => mode = Mode::Mock,
            "--wav" => mode = Mode::Wav(it.next().ok_or("--wav needs a path")?),
            "--device" => {
                let name = match it.peek() {
                    Some(n) if !n.starts_with("--") => it.next(),
                    _ => None,
                };
                mode = Mode::Device(name);
            }
            "--list-devices" => mode = Mode::ListDevices,
            "--pipe" => pipe = it.next().ok_or("--pipe needs a path")?,
            "-h" | "--help" => return Err(USAGE.into()),
            other => return Err(format!("unknown argument {other}\n{USAGE}")),
        }
    }
    Ok(Args { mode, pipe })
}

fn main() {
    let args = match parse_args() {
        Ok(a) => a,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(2);
        }
    };
    if let Mode::ListDevices = args.mode {
        list_devices();
        return;
    }

    let stop = Arc::new(AtomicBool::new(false));
    {
        let stop = stop.clone();
        ctrlc::set_handler(move || stop.store(true, Ordering::SeqCst)).expect("install Ctrl+C handler");
    }

    let (producer, consumer) = SpscRingBuffer::new();
    let writer = spawn_writer(args.pipe.clone(), consumer, stop.clone()).expect("spawn writer thread");
    eprintln!("[feed] streaming to {} (Ctrl+C to stop)", args.pipe);

    let result = match args.mode {
        Mode::Mock => {
            let mut src = MockAudioSource::new(SAMPLE_RATE as f64);
            run_paced(&producer, &stop, move || src.next_pair());
            Ok(())
        }
        Mode::Wav(path) => load_wav(&path).map(|wav| {
            let mut i = 0usize;
            run_paced(&producer, &stop, move || {
                let pair = wav[i];
                i = (i + 1) % wav.len();
                pair
            })
        }),
        Mode::Device(name) => run_device(name.as_deref(), producer, &stop),
        Mode::ListDevices => unreachable!(),
    };

    stop.store(true, Ordering::SeqCst);
    let _ = writer.join();
    match result {
        Ok(()) => eprintln!("[feed] stopped"),
        Err(e) => {
            eprintln!("[feed] error: {e}");
            std::process::exit(1);
        }
    }
}

/// Generate audio pair-by-pair and push 512-pair frames paced to real time (48 kHz).
fn run_paced(producer: &SpscProducer, stop: &AtomicBool, mut next_pair: impl FnMut() -> (i16, i16)) {
    let frame_dur = Duration::from_secs_f64(FRAME_PAIRS as f64 / SAMPLE_RATE as f64);
    let mut acc = FrameAccumulator::new();
    let start = Instant::now();
    let mut sent: u32 = 0;
    while !stop.load(Ordering::Relaxed) {
        for _ in 0..FRAME_PAIRS {
            let (l, r) = next_pair();
            acc.push_pair(l, r, &mut |f| {
                producer.push(f);
            });
        }
        sent += 1;
        let deadline = start + frame_dur * sent;
        let now = Instant::now();
        if deadline > now {
            std::thread::sleep(deadline - now);
        }
    }
}

/// Parse a 16-bit PCM WAV into stereo pairs (mono is duplicated, extra channels ignored).
fn load_wav(path: &str) -> Result<Vec<(i16, i16)>, String> {
    let bytes = std::fs::read(path).map_err(|e| format!("read {path}: {e}"))?;
    if bytes.len() < 12 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err(format!("{path}: not a RIFF/WAVE file"));
    }
    let (mut channels, mut rate, mut bits, mut data) = (0u16, 0u32, 0u16, None);
    let mut pos = 12;
    while pos + 8 <= bytes.len() {
        let id = &bytes[pos..pos + 4];
        let len = u32::from_le_bytes(bytes[pos + 4..pos + 8].try_into().unwrap()) as usize;
        let body = &bytes[pos + 8..(pos + 8 + len).min(bytes.len())];
        match id {
            b"fmt " if body.len() >= 16 => {
                let format = u16::from_le_bytes([body[0], body[1]]);
                if format != 1 && format != 0xFFFE {
                    return Err(format!("{path}: unsupported WAV format tag {format} (need PCM)"));
                }
                channels = u16::from_le_bytes([body[2], body[3]]);
                rate = u32::from_le_bytes(body[4..8].try_into().unwrap());
                bits = u16::from_le_bytes([body[14], body[15]]);
            }
            b"data" => data = Some(body),
            _ => {}
        }
        pos += 8 + len + (len & 1);
    }
    let data = data.ok_or(format!("{path}: no data chunk"))?;
    if bits != 16 || channels == 0 {
        return Err(format!("{path}: need 16-bit PCM, got {bits}-bit {channels}ch"));
    }
    if rate != SAMPLE_RATE {
        eprintln!("[feed] warning: {path} is {rate} Hz; streaming at 48 kHz pacing without resampling");
    }
    let stride = channels as usize * 2;
    let pairs: Vec<(i16, i16)> = data
        .chunks_exact(stride)
        .map(|c| {
            let l = i16::from_le_bytes([c[0], c[1]]);
            let r = if channels >= 2 { i16::from_le_bytes([c[2], c[3]]) } else { l };
            (l, r)
        })
        .collect();
    if pairs.is_empty() {
        return Err(format!("{path}: empty data chunk"));
    }
    eprintln!("[feed] loaded {path}: {} frames, {rate} Hz, {channels}ch (looping)", pairs.len());
    Ok(pairs)
}

fn list_devices() {
    let host = cpal::default_host();
    let default = host.default_input_device().and_then(|d| d.name().ok());
    match host.input_devices() {
        Ok(devs) => {
            for d in devs {
                let name = d.name().unwrap_or_else(|_| "<unknown>".into());
                let cfg = d
                    .default_input_config()
                    .map(|c| format!("{} Hz, {}ch, {:?}", c.sample_rate().0, c.channels(), c.sample_format()))
                    .unwrap_or_else(|e| format!("({e})"));
                let mark = if Some(&name) == default.as_ref() { " [default]" } else { "" };
                println!("{name}{mark} — {cfg}");
            }
        }
        Err(e) => eprintln!("[feed] cannot enumerate input devices: {e}"),
    }
}

/// Live capture from a WASAPI input device. Prefers 48 kHz; otherwise streams the
/// device's native rate unresampled (warned).
fn run_device(name: Option<&str>, producer: SpscProducer, stop: &AtomicBool) -> Result<(), String> {
    let host = cpal::default_host();
    let device = match name {
        Some(sub) => {
            let sub_l = sub.to_lowercase();
            host.input_devices()
                .map_err(|e| e.to_string())?
                .find(|d| d.name().map(|n| n.to_lowercase().contains(&sub_l)).unwrap_or(false))
                .ok_or(format!("no input device matching \"{sub}\" (try --list-devices)"))?
        }
        None => host.default_input_device().ok_or("no default input device")?,
    };
    let dev_name = device.name().unwrap_or_default();
    // Prefer 48 kHz in F32, then I16 (the formats the callback handles).
    let ranges: Vec<_> = device.supported_input_configs().map_err(|e| e.to_string())?.collect();
    let supported = [cpal::SampleFormat::F32, cpal::SampleFormat::I16]
        .iter()
        .find_map(|fmt| {
            ranges.iter().find(|r| {
                r.sample_format() == *fmt
                    && r.min_sample_rate().0 <= SAMPLE_RATE
                    && r.max_sample_rate().0 >= SAMPLE_RATE
            })
        })
        .map(|r| r.with_sample_rate(cpal::SampleRate(SAMPLE_RATE)));
    let supported = match supported {
        Some(s) => s,
        None => device.default_input_config().map_err(|e| e.to_string())?,
    };
    let rate = supported.sample_rate().0;
    if rate != SAMPLE_RATE {
        eprintln!("[feed] warning: device runs at {rate} Hz; streaming without resampling");
    }
    let format = supported.sample_format();
    let config: cpal::StreamConfig = supported.into();
    let channels = config.channels as usize;
    eprintln!("[feed] capturing \"{dev_name}\" at {rate} Hz, {channels}ch, {format:?}");

    let err_fn = |e: cpal::StreamError| eprintln!("[feed] stream error: {e}");
    let mut acc = FrameAccumulator::new();
    let mut emit = move |f| {
        producer.push(f);
    };
    let stream = match format {
        cpal::SampleFormat::F32 => device.build_input_stream(
            &config,
            move |data: &[f32], _: &cpal::InputCallbackInfo| {
                for c in data.chunks_exact(channels) {
                    let r = if channels >= 2 { c[1] } else { c[0] };
                    acc.push_pair(f32_to_i16(c[0]), f32_to_i16(r), &mut emit);
                }
            },
            err_fn,
            None,
        ),
        cpal::SampleFormat::I16 => device.build_input_stream(
            &config,
            move |data: &[i16], _: &cpal::InputCallbackInfo| {
                for c in data.chunks_exact(channels) {
                    let r = if channels >= 2 { c[1] } else { c[0] };
                    acc.push_pair(c[0], r, &mut emit);
                }
            },
            err_fn,
            None,
        ),
        other => return Err(format!("unsupported device sample format {other:?}")),
    }
    .map_err(|e| e.to_string())?;
    stream.play().map_err(|e| e.to_string())?;
    while !stop.load(Ordering::Relaxed) {
        std::thread::sleep(Duration::from_millis(50));
    }
    drop(stream);
    Ok(())
}
