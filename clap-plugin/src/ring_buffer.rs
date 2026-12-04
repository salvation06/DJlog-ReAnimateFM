//! Lock-free SPSC ring buffer for real-time safety.
//!
//! The audio callback pushes PcmFrames into this buffer without allocating.
//! A dedicated pipe writer thread drains it at its own pace.
//! Storage is heap-allocated once at construction (never on the stack).

use std::cell::UnsafeCell;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use crate::PcmFrame;

/// Slots in the ring (one is kept empty, so CAPACITY-1 frames ≈ 2.7 s of audio).
pub const CAPACITY: usize = 256;

struct Inner {
    buf: Box<[UnsafeCell<PcmFrame>]>,
    head: AtomicUsize, // producer writes here
    tail: AtomicUsize, // consumer reads here
}

// SAFETY: single-producer / single-consumer is enforced by SpscProducer / SpscConsumer
// (neither is Clone), and slot ownership is handed over via acquire/release on head/tail.
unsafe impl Send for Inner {}
unsafe impl Sync for Inner {}

pub struct SpscProducer {
    inner: Arc<Inner>,
}

pub struct SpscConsumer {
    inner: Arc<Inner>,
}

pub struct SpscRingBuffer;

impl SpscRingBuffer {
    /// Create a new SPSC pair. Producer goes to the audio callback; Consumer goes to the pipe thread.
    #[allow(clippy::new_ret_no_self)]
    pub fn new() -> (SpscProducer, SpscConsumer) {
        let buf: Box<[UnsafeCell<PcmFrame>]> =
            (0..CAPACITY).map(|_| UnsafeCell::new(PcmFrame::default())).collect();
        let inner = Arc::new(Inner {
            buf,
            head: AtomicUsize::new(0),
            tail: AtomicUsize::new(0),
        });
        (SpscProducer { inner: inner.clone() }, SpscConsumer { inner })
    }
}

impl SpscProducer {
    /// Push a frame. Returns false and drops the frame if the buffer is full.
    /// Non-blocking, allocation-free — safe to call from an audio callback.
    pub fn push(&self, frame: PcmFrame) -> bool {
        let head = self.inner.head.load(Ordering::Relaxed);
        let next = (head + 1) % CAPACITY;
        if next == self.inner.tail.load(Ordering::Acquire) {
            return false; // full — drop frame, preserve real-time guarantee
        }
        // SAFETY: only the producer writes slot `head`, and the consumer won't read it until head advances.
        unsafe {
            *self.inner.buf[head].get() = frame;
        }
        self.inner.head.store(next, Ordering::Release);
        true
    }
}

impl SpscConsumer {
    /// Pop a frame. Returns None if empty. Non-blocking.
    pub fn pop(&self) -> Option<PcmFrame> {
        let tail = self.inner.tail.load(Ordering::Relaxed);
        if tail == self.inner.head.load(Ordering::Acquire) {
            return None;
        }
        // SAFETY: only the consumer reads slot `tail`, and the producer won't overwrite it until tail advances.
        let frame = unsafe { *self.inner.buf[tail].get() };
        self.inner.tail.store((tail + 1) % CAPACITY, Ordering::Release);
        Some(frame)
    }

    /// Discard everything currently queued; returns how many frames were dropped.
    pub fn clear(&self) -> usize {
        let mut n = 0;
        while self.pop().is_some() {
            n += 1;
        }
        n
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(seq: u64) -> PcmFrame {
        let mut f = PcmFrame { sequence: seq, ..PcmFrame::default() };
        f.samples[0] = seq as i16;
        f.samples[1023] = -(seq as i16);
        f
    }

    #[test]
    fn push_pop_fifo() {
        let (p, c) = SpscRingBuffer::new();
        assert!(c.pop().is_none());
        for i in 0..10 {
            assert!(p.push(frame(i)));
        }
        for i in 0..10 {
            let f = c.pop().unwrap();
            assert_eq!(f.sequence, i);
            assert_eq!(f.samples[0], i as i16);
            assert_eq!(f.samples[1023], -(i as i16));
        }
        assert!(c.pop().is_none());
    }

    #[test]
    fn full_drops_new_frames() {
        let (p, c) = SpscRingBuffer::new();
        for i in 0..(CAPACITY - 1) as u64 {
            assert!(p.push(frame(i)), "push {i}");
        }
        assert!(!p.push(frame(9999)), "buffer should be full");
        assert_eq!(c.pop().unwrap().sequence, 0);
        assert!(p.push(frame(9999)));
        assert_eq!(c.clear(), CAPACITY - 1);
    }

    #[test]
    fn wraparound_keeps_order() {
        let (p, c) = SpscRingBuffer::new();
        let mut next_pop = 0u64;
        for i in 0..(CAPACITY as u64 * 5) {
            assert!(p.push(frame(i)));
            if i % 3 != 0 {
                // keep the buffer partially full while indices wrap many times
                assert_eq!(c.pop().unwrap().sequence, next_pop);
                next_pop += 1;
            }
            while i % 50 == 49 && c.pop().map(|f| assert_eq!(f.sequence, next_pop)).is_some() {
                next_pop += 1;
            }
        }
        while let Some(f) = c.pop() {
            assert_eq!(f.sequence, next_pop);
            next_pop += 1;
        }
        assert_eq!(next_pop, CAPACITY as u64 * 5);
    }

    #[test]
    fn threaded_spsc() {
        let (p, c) = SpscRingBuffer::new();
        let n = 20_000u64;
        let t = std::thread::spawn(move || {
            let mut i = 0;
            while i < n {
                if p.push(frame(i)) {
                    i += 1;
                }
            }
        });
        let mut expect = 0;
        while expect < n {
            if let Some(f) = c.pop() {
                assert_eq!(f.sequence, expect);
                expect += 1;
            }
        }
        t.join().unwrap();
    }
}
