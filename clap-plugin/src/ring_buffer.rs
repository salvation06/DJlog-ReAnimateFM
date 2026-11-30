//! Lock-free SPSC ring buffer for ASIO real-time safety.
//!
//! The ASIO callback pushes PcmFrames into this buffer without allocating.
//! A dedicated pipe writer thread drains it at its own pace.
//! This eliminates blocking syscalls from the ASIO hot path (Skeptic P0 fix).

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;
use std::cell::UnsafeCell;
use crate::PcmFrame;

const CAPACITY: usize = 256;

struct Inner {
    buf: UnsafeCell<[PcmFrame; CAPACITY]>,
    head: AtomicUsize, // producer writes here
    tail: AtomicUsize, // consumer reads here
}

// SAFETY: We enforce single-producer / single-consumer via SpscProducer / SpscConsumer.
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
    /// Create a new SPSC pair. Producer goes to the ASIO callback; Consumer goes to the pipe thread.
    pub fn new() -> (SpscProducer, SpscConsumer) {
        let inner = Arc::new(Inner {
            // SAFETY: PcmFrame is Copy-able via Default.
            buf: UnsafeCell::new(std::array::from_fn(|_| PcmFrame::default())),
            head: AtomicUsize::new(0),
            tail: AtomicUsize::new(0),
        });
        (SpscProducer { inner: inner.clone() }, SpscConsumer { inner })
    }
}

impl SpscProducer {
    /// Push a frame. Returns false and drops the frame if the buffer is full.
    /// Non-blocking — safe to call from ASIO callback.
    pub fn push(&self, frame: PcmFrame) -> bool {
        let head = self.inner.head.load(Ordering::Relaxed);
        let next = (head + 1) % CAPACITY;
        if next == self.inner.tail.load(Ordering::Acquire) {
            return false; // full — drop frame, preserve real-time guarantee
        }
        // SAFETY: Only the producer writes to buf[head].
        unsafe {
            (*self.inner.buf.get())[head] = frame;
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
        // SAFETY: Only the consumer reads from buf[tail].
        let frame = unsafe { (*self.inner.buf.get())[tail].clone() };
        self.inner.tail.store((tail + 1) % CAPACITY, Ordering::Release);
        Some(frame)
    }
}
