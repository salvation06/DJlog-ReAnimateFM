//! AudioSource trait — mockable interface for ASIO audio capture.

use crate::{PcmFrame, ControlEvent};

pub trait AudioSource: Send {
    /// Read the next PCM frame. Returns None if no data is available.
    fn read_frame(&mut self) -> Option<PcmFrame>;

    /// Drain any pending control events (knob/EQ changes).
    fn control_events(&mut self) -> Vec<ControlEvent>;

    /// Called when the host activates the plugin.
    fn activate(&mut self, sample_rate: f64, max_frames: usize);

    /// Called when the host deactivates the plugin.
    fn deactivate(&mut self);
}
