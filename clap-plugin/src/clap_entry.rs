//! CLAP entry point, plugin factory, plugin vtable and audio-ports extension.
//!
//! One plugin: "ReAnimate Capture" (fm.reanimate.capture) — stereo pass-through that
//! taps the main input into the named-pipe stream via XenyxAudioSource.

use std::ffi::{c_char, c_void, CStr};
use std::ptr;

use clap_sys::entry::clap_plugin_entry;
use clap_sys::ext::audio_ports::{
    clap_audio_port_info, clap_plugin_audio_ports, CLAP_AUDIO_PORT_IS_MAIN, CLAP_EXT_AUDIO_PORTS,
    CLAP_PORT_STEREO,
};
use clap_sys::host::clap_host;
use clap_sys::id::CLAP_INVALID_ID;
use clap_sys::plugin::{clap_plugin, clap_plugin_descriptor};
use clap_sys::plugin_factory::{clap_plugin_factory, CLAP_PLUGIN_FACTORY_ID};
use clap_sys::plugin_features::{
    CLAP_PLUGIN_FEATURE_ANALYZER, CLAP_PLUGIN_FEATURE_AUDIO_EFFECT, CLAP_PLUGIN_FEATURE_STEREO,
};
use clap_sys::process::{clap_process, clap_process_status, CLAP_PROCESS_CONTINUE, CLAP_PROCESS_ERROR};
use clap_sys::string_sizes::CLAP_NAME_SIZE;
use clap_sys::version::{clap_version_is_compatible, CLAP_VERSION};

use crate::XenyxAudioSource;

pub const PLUGIN_ID: &CStr = c"fm.reanimate.capture";

struct Features([*const c_char; 4]);
// SAFETY: points only at 'static C string literals.
unsafe impl Sync for Features {}

static FEATURES: Features = Features([
    CLAP_PLUGIN_FEATURE_AUDIO_EFFECT.as_ptr(),
    CLAP_PLUGIN_FEATURE_ANALYZER.as_ptr(),
    CLAP_PLUGIN_FEATURE_STEREO.as_ptr(),
    ptr::null(),
]);

static DESCRIPTOR: clap_plugin_descriptor = clap_plugin_descriptor {
    clap_version: CLAP_VERSION,
    id: PLUGIN_ID.as_ptr(),
    name: c"ReAnimate Capture".as_ptr(),
    vendor: c"ReAnimate FM".as_ptr(),
    url: c"".as_ptr(),
    manual_url: c"".as_ptr(),
    support_url: c"".as_ptr(),
    version: c"1.0.0".as_ptr(),
    description: c"Streams the stereo input to the ReAnimate FM named pipe".as_ptr(),
    features: &FEATURES.0 as *const [*const c_char; 4] as *const *const c_char,
};

#[no_mangle]
pub static clap_entry: clap_plugin_entry = clap_plugin_entry {
    clap_version: CLAP_VERSION,
    init: Some(entry_init),
    deinit: Some(entry_deinit),
    get_factory: Some(entry_get_factory),
};

static FACTORY: clap_plugin_factory = clap_plugin_factory {
    get_plugin_count: Some(factory_get_plugin_count),
    get_plugin_descriptor: Some(factory_get_plugin_descriptor),
    create_plugin: Some(factory_create_plugin),
};

static AUDIO_PORTS: clap_plugin_audio_ports = clap_plugin_audio_ports {
    count: Some(audio_ports_count),
    get: Some(audio_ports_get),
};

unsafe extern "C" fn entry_init(_plugin_path: *const c_char) -> bool {
    true
}

unsafe extern "C" fn entry_deinit() {}

unsafe extern "C" fn entry_get_factory(factory_id: *const c_char) -> *const c_void {
    if !factory_id.is_null() && CStr::from_ptr(factory_id) == CLAP_PLUGIN_FACTORY_ID {
        &FACTORY as *const clap_plugin_factory as *const c_void
    } else {
        ptr::null()
    }
}

unsafe extern "C" fn factory_get_plugin_count(_f: *const clap_plugin_factory) -> u32 {
    1
}

unsafe extern "C" fn factory_get_plugin_descriptor(
    _f: *const clap_plugin_factory,
    index: u32,
) -> *const clap_plugin_descriptor {
    if index == 0 { &DESCRIPTOR } else { ptr::null() }
}

/// Per-instance state. `clap` must stay the first field; the host only sees `&clap`.
#[repr(C)]
struct Plugin {
    clap: clap_plugin,
    _host: *const clap_host,
    source: XenyxAudioSource,
}

unsafe extern "C" fn factory_create_plugin(
    _f: *const clap_plugin_factory,
    host: *const clap_host,
    plugin_id: *const c_char,
) -> *const clap_plugin {
    if host.is_null() || plugin_id.is_null() || !clap_version_is_compatible((*host).clap_version) {
        return ptr::null();
    }
    if CStr::from_ptr(plugin_id) != PLUGIN_ID {
        return ptr::null();
    }
    let plugin = Box::into_raw(Box::new(Plugin {
        clap: clap_plugin {
            desc: &DESCRIPTOR,
            plugin_data: ptr::null_mut(),
            init: Some(plugin_init),
            destroy: Some(plugin_destroy),
            activate: Some(plugin_activate),
            deactivate: Some(plugin_deactivate),
            start_processing: Some(plugin_start_processing),
            stop_processing: Some(plugin_stop_processing),
            reset: Some(plugin_reset),
            process: Some(plugin_process),
            get_extension: Some(plugin_get_extension),
            on_main_thread: Some(plugin_on_main_thread),
        },
        _host: host,
        source: XenyxAudioSource::default(),
    }));
    (*plugin).clap.plugin_data = plugin as *mut c_void;
    &(*plugin).clap
}

/// SAFETY: `p` must be a clap_plugin created by `factory_create_plugin` and not yet destroyed.
unsafe fn instance<'a>(p: *const clap_plugin) -> &'a mut Plugin {
    &mut *((*p).plugin_data as *mut Plugin)
}

unsafe extern "C" fn plugin_init(_p: *const clap_plugin) -> bool {
    true
}

unsafe extern "C" fn plugin_destroy(p: *const clap_plugin) {
    if p.is_null() {
        return;
    }
    let plugin = Box::from_raw((*p).plugin_data as *mut Plugin);
    drop(plugin); // XenyxAudioSource::drop stops and joins the writer thread
}

unsafe extern "C" fn plugin_activate(p: *const clap_plugin, sample_rate: f64, _min: u32, _max: u32) -> bool {
    // Non-48 kHz hosts are still streamed as-is; resampling is out of scope.
    instance(p).source.activate(sample_rate)
}

unsafe extern "C" fn plugin_deactivate(p: *const clap_plugin) {
    instance(p).source.deactivate();
}

unsafe extern "C" fn plugin_start_processing(_p: *const clap_plugin) -> bool {
    true
}

unsafe extern "C" fn plugin_stop_processing(_p: *const clap_plugin) {}

unsafe extern "C" fn plugin_reset(p: *const clap_plugin) {
    instance(p).source.reset();
}

/// Audio thread: pass input through to output and tap it. No alloc / syscalls / locks.
unsafe extern "C" fn plugin_process(p: *const clap_plugin, process: *const clap_process) -> clap_process_status {
    if p.is_null() || process.is_null() {
        return CLAP_PROCESS_ERROR;
    }
    let plugin = instance(p);
    let process = &*process;
    let n = process.frames_count as usize;

    let (in_l, in_r) = match channel_pair(process.audio_inputs, process.audio_inputs_count) {
        Some(pair) => pair,
        None => (ptr::null(), ptr::null()),
    };

    if process.audio_outputs_count >= 1 && !process.audio_outputs.is_null() {
        let out = &*process.audio_outputs;
        if !out.data32.is_null() {
            for ch in 0..out.channel_count as usize {
                let dst = *out.data32.add(ch) as *mut f32;
                if dst.is_null() {
                    continue;
                }
                let src = if ch == 0 { in_l } else { in_r };
                if src.is_null() {
                    ptr::write_bytes(dst, 0, n);
                } else if !ptr::eq(src, dst) {
                    ptr::copy(src, dst, n); // copy handles in-place / overlap
                }
            }
        }
    }

    if !in_l.is_null() && n > 0 {
        let left = std::slice::from_raw_parts(in_l, n);
        let right = std::slice::from_raw_parts(in_r, n);
        plugin.source.process_stereo(left, right);
    }
    CLAP_PROCESS_CONTINUE
}

/// Left/right f32 channel pointers of the first input port (mono input is duplicated).
unsafe fn channel_pair(
    buffers: *const clap_sys::audio_buffer::clap_audio_buffer,
    count: u32,
) -> Option<(*const f32, *const f32)> {
    if count == 0 || buffers.is_null() {
        return None;
    }
    let buf = &*buffers;
    if buf.data32.is_null() || buf.channel_count == 0 {
        return None;
    }
    let l = *buf.data32;
    let r = if buf.channel_count >= 2 { *buf.data32.add(1) } else { l };
    if l.is_null() || r.is_null() {
        return None;
    }
    Some((l, r))
}

unsafe extern "C" fn plugin_get_extension(_p: *const clap_plugin, id: *const c_char) -> *const c_void {
    if !id.is_null() && CStr::from_ptr(id) == CLAP_EXT_AUDIO_PORTS {
        &AUDIO_PORTS as *const clap_plugin_audio_ports as *const c_void
    } else {
        ptr::null()
    }
}

unsafe extern "C" fn plugin_on_main_thread(_p: *const clap_plugin) {}

unsafe extern "C" fn audio_ports_count(_p: *const clap_plugin, _is_input: bool) -> u32 {
    1
}

unsafe extern "C" fn audio_ports_get(
    _p: *const clap_plugin,
    index: u32,
    is_input: bool,
    info: *mut clap_audio_port_info,
) -> bool {
    if index != 0 || info.is_null() {
        return false;
    }
    let info = &mut *info;
    info.id = 0;
    write_name(&mut info.name, if is_input { "Main In" } else { "Main Out" });
    info.flags = CLAP_AUDIO_PORT_IS_MAIN;
    info.channel_count = 2;
    info.port_type = CLAP_PORT_STEREO.as_ptr();
    info.in_place_pair = CLAP_INVALID_ID;
    true
}

fn write_name(dst: &mut [c_char; CLAP_NAME_SIZE], name: &str) {
    dst.fill(0);
    for (d, &b) in dst.iter_mut().zip(name.as_bytes().iter().take(CLAP_NAME_SIZE - 1)) {
        *d = b as c_char;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use clap_sys::audio_buffer::clap_audio_buffer;

    /// Drive the plugin through the C ABI like a host would.
    #[test]
    fn host_round_trip() {
        unsafe {
            let entry = &clap_entry;
            assert!((entry.init.unwrap())(c"".as_ptr()));
            let factory = (entry.get_factory.unwrap())(CLAP_PLUGIN_FACTORY_ID.as_ptr()) as *const clap_plugin_factory;
            assert!(!factory.is_null());
            assert_eq!(((*factory).get_plugin_count.unwrap())(factory), 1);
            let desc = ((*factory).get_plugin_descriptor.unwrap())(factory, 0);
            assert_eq!(CStr::from_ptr((*desc).id), PLUGIN_ID);
            assert_eq!(CStr::from_ptr(*(*desc).features), CLAP_PLUGIN_FEATURE_AUDIO_EFFECT);
            assert!((*(*desc).features.add(3)).is_null());

            let host = clap_host {
                clap_version: CLAP_VERSION,
                host_data: ptr::null_mut(),
                name: c"test".as_ptr(),
                vendor: c"test".as_ptr(),
                url: c"".as_ptr(),
                version: c"1".as_ptr(),
                get_extension: None,
                request_restart: None,
                request_process: None,
                request_callback: None,
            };
            let plugin = ((*factory).create_plugin.unwrap())(factory, &host, PLUGIN_ID.as_ptr());
            assert!(!plugin.is_null());
            let pl = &*plugin;
            assert!((pl.init.unwrap())(plugin));

            let ports = (pl.get_extension.unwrap())(plugin, CLAP_EXT_AUDIO_PORTS.as_ptr()) as *const clap_plugin_audio_ports;
            assert!(!ports.is_null());
            let mut info: clap_audio_port_info = std::mem::zeroed();
            assert!(((*ports).get.unwrap())(plugin, 0, true, &mut info));
            assert_eq!(info.channel_count, 2);
            assert_eq!(CStr::from_ptr(info.port_type), CLAP_PORT_STEREO);

            // Use a pipe path nobody serves so the writer just retries quietly.
            instance(plugin).source = XenyxAudioSource::new(r"\\.\pipe\reanimatefm-unit-test-none".into());
            assert!((pl.activate.unwrap())(plugin, 48_000.0, 1, 4096));
            assert!((pl.start_processing.unwrap())(plugin));

            let n = 333usize;
            let in_l: Vec<f32> = (0..n).map(|i| i as f32 / n as f32).collect();
            let in_r: Vec<f32> = in_l.iter().map(|v| -v).collect();
            let mut out_l = vec![9.0f32; n];
            let mut out_r = vec![9.0f32; n];
            let in_ptrs = [in_l.as_ptr(), in_r.as_ptr()];
            let out_ptrs = [out_l.as_mut_ptr() as *const f32, out_r.as_mut_ptr() as *const f32];
            let input = clap_audio_buffer { data32: in_ptrs.as_ptr(), data64: ptr::null(), channel_count: 2, latency: 0, constant_mask: 0 };
            let mut output = clap_audio_buffer { data32: out_ptrs.as_ptr(), data64: ptr::null(), channel_count: 2, latency: 0, constant_mask: 0 };
            let proc_ = clap_process {
                steady_time: 0,
                frames_count: n as u32,
                transport: ptr::null(),
                audio_inputs: &input,
                audio_outputs: &mut output,
                audio_inputs_count: 1,
                audio_outputs_count: 1,
                in_events: ptr::null(),
                out_events: ptr::null(),
            };
            for _ in 0..4 {
                assert_eq!((pl.process.unwrap())(plugin, &proc_), CLAP_PROCESS_CONTINUE);
            }
            assert_eq!(out_l, in_l);
            assert_eq!(out_r, in_r);

            (pl.stop_processing.unwrap())(plugin);
            (pl.deactivate.unwrap())(plugin);
            (pl.destroy.unwrap())(plugin);
            (entry.deinit.unwrap())();
        }
    }
}
