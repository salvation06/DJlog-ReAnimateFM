//! ReAnimate FM egui UI — full dashboard layout.

use std::sync::{Arc, Mutex};
use eframe::egui::{self, Color32, RichText, Stroke, Vec2};
use egui_plot::{Bar, BarChart, Line, Plot, PlotPoints};
use crate::audio::VisualizerState;
use crate::ipc::VisualizerPoller;

pub struct ReAnimateApp {
    poller: VisualizerPoller,
    state: Arc<Mutex<VisualizerState>>,
}

impl ReAnimateApp {
    pub fn new(_cc: &eframe::CreationContext<'_>) -> Self {
        let poller = VisualizerPoller::new("http://localhost:3722");
        poller.start_polling();
        let state = poller.state.clone();
        Self { poller, state }
    }
}

impl eframe::App for ReAnimateApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        // Request continuous repaints for smooth animation
        ctx.request_repaint_after(std::time::Duration::from_millis(50));

        let state = self.state.lock().unwrap().clone();

        // ── Top bar ──────────────────────────────────────────────────────────
        egui::TopBottomPanel::top("header").show(ctx, |ui| {
            ui.horizontal(|ui| {
                ui.heading(RichText::new("🎙 ReAnimate FM").size(22.0).color(Color32::from_rgb(255, 100, 180)));
                ui.separator();
                let (dot, label) = if state.connected {
                    (Color32::GREEN, "● LIVE")
                } else {
                    (Color32::RED, "● OFFLINE")
                };
                ui.label(RichText::new(label).color(dot).size(14.0));
                ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                    ui.label(RichText::new(format!("BPM: {:.0}", state.latest.bpm_estimate))
                        .size(18.0).color(Color32::YELLOW));
                });
            });
        });

        // ── Bottom artifact list ──────────────────────────────────────────────
        egui::TopBottomPanel::bottom("artifacts").min_height(120.0).show(ctx, |ui| {
            ui.label(RichText::new("Generated Tracks").size(14.0).color(Color32::LIGHT_GRAY));
            egui::ScrollArea::horizontal().show(ui, |ui| {
                ui.horizontal(|ui| {
                    for art in &state.artifacts {
                        let color = match art.status.as_str() {
                            "ready" => Color32::GREEN,
                            "generating" => Color32::YELLOW,
                            "queued" => Color32::LIGHT_BLUE,
                            _ => Color32::RED,
                        };
                        egui::Frame::none()
                            .fill(Color32::from_gray(30))
                            .inner_margin(8.0)
                            .rounding(6.0)
                            .show(ui, |ui| {
                                ui.set_width(160.0);
                                ui.label(RichText::new(&art.status).color(color));
                                ui.label(RichText::new(art.job_id.chars().take(12).collect::<String>())
                                    .size(10.0).color(Color32::GRAY));
                                if let Some(dur) = art.duration_seconds {
                                    ui.label(format!("{dur:.1}s"));
                                }
                            });
                        ui.add_space(4.0);
                    }
                });
            });
        });

        // ── Main content ──────────────────────────────────────────────────────
        egui::CentralPanel::default().show(ctx, |ui| {
            ui.columns(3, |cols| {
                // ── Col 0: VU Meter ───────────────────────────────────────────
                cols[0].vertical_centered(|ui| {
                    ui.label(RichText::new("VU METER").size(12.0).color(Color32::GRAY));
                    ui.add_space(8.0);
                    let rms = state.latest.rms_db;
                    let normalized = ((rms + 96.0) / 96.0).clamp(0.0, 1.0);
                    let color = if normalized > 0.9 { Color32::RED }
                        else if normalized > 0.7 { Color32::YELLOW }
                        else { Color32::from_rgb(50, 220, 50) };

                    let (rect, _) = ui.allocate_exact_size(Vec2::new(60.0, 200.0), egui::Sense::hover());
                    let painter = ui.painter();
                    painter.rect_filled(rect, 4.0, Color32::from_gray(20));
                    let fill_h = rect.height() * normalized;
                    let fill_rect = egui::Rect::from_min_size(
                        egui::pos2(rect.min.x, rect.max.y - fill_h),
                        Vec2::new(rect.width(), fill_h),
                    );
                    painter.rect_filled(fill_rect, 4.0, color);
                    ui.label(RichText::new(format!("{rms:.1} dBFS")).size(11.0));
                });

                // ── Col 1: Waveform + EQ Bars ─────────────────────────────────
                cols[1].vertical(|ui| {
                    ui.label(RichText::new("WAVEFORM").size(12.0).color(Color32::GRAY));
                    let waveform_points: PlotPoints = if !state.waveform.is_empty() {
                        state.waveform.iter().enumerate()
                            .map(|(i, &v)| [i as f64, v as f64])
                            .collect()
                    } else {
                        PlotPoints::from(vec![[0.0, 0.0], [1.0, 0.0]])
                    };
                    Plot::new("waveform")
                        .height(120.0)
                        .show_axes(false)
                        .show_grid(false)
                        .include_y(-1.0)
                        .include_y(1.0)
                        .show(ui, |plot_ui| {
                            plot_ui.line(Line::new(waveform_points)
                                .color(Color32::from_rgb(100, 200, 255))
                                .width(1.0));
                        });

                    ui.add_space(8.0);
                    ui.label(RichText::new("EQ BANDS").size(12.0).color(Color32::GRAY));
                    let bars = vec![
                        Bar::new(0.0, state.latest.band_energy_low as f64)
                            .width(0.6).fill(Color32::from_rgb(255, 80, 80)).name("80Hz"),
                        Bar::new(1.0, state.latest.band_energy_mid as f64)
                            .width(0.6).fill(Color32::from_rgb(80, 255, 80)).name("2.5kHz"),
                        Bar::new(2.0, state.latest.band_energy_high as f64)
                            .width(0.6).fill(Color32::from_rgb(80, 80, 255)).name("12kHz"),
                    ];
                    Plot::new("eq_bars")
                        .height(100.0)
                        .show_axes(false)
                        .include_y(0.0)
                        .include_y(1.0)
                        .show(ui, |plot_ui| {
                            plot_ui.bar_chart(BarChart::new(bars));
                        });
                });

                // ── Col 2: RMS History + Job Status ───────────────────────────
                cols[2].vertical(|ui| {
                    ui.label(RichText::new("RMS HISTORY (5s)").size(12.0).color(Color32::GRAY));
                    let rms_points: PlotPoints = state.history_rms.iter().enumerate()
                        .map(|(i, &v)| [i as f64, v as f64])
                        .collect();
                    Plot::new("rms_history")
                        .height(120.0)
                        .show_axes(false)
                        .show_grid(false)
                        .include_y(-96.0)
                        .include_y(0.0)
                        .show(ui, |plot_ui| {
                            plot_ui.line(Line::new(rms_points)
                                .color(Color32::from_rgb(255, 180, 50))
                                .width(1.5));
                        });

                    ui.add_space(8.0);
                    ui.label(RichText::new("JOB STATUS").size(12.0).color(Color32::GRAY));
                    let (status_color, status_text) = match state.latest.job_status.as_str() {
                        "ready" => (Color32::GREEN, "✅ READY"),
                        "generating" => (Color32::YELLOW, "⚡ GENERATING"),
                        "queued" => (Color32::LIGHT_BLUE, "⏳ QUEUED"),
                        "failed" => (Color32::RED, "❌ FAILED"),
                        _ => (Color32::GRAY, "⬜ IDLE"),
                    };
                    egui::Frame::none()
                        .fill(Color32::from_gray(25))
                        .inner_margin(16.0)
                        .rounding(8.0)
                        .stroke(Stroke::new(1.0, status_color))
                        .show(ui, |ui| {
                            ui.centered_and_justified(|ui| {
                                ui.label(RichText::new(status_text)
                                    .size(20.0).color(status_color));
                            });
                        });
                });
            });
        });
    }
}
