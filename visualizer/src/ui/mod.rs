//! ReAnimate FM egui UI — dashboard with a painted "neon vinyl" theme.
//! Everything (gradient backdrop, grid, logo, spinning record watermark) is
//! drawn with egui primitives: no image assets to ship.

use crate::audio::VisualizerState;
use crate::ipc::{Command, VisualizerPoller};
use eframe::egui::{
    self, epaint::Mesh, Align2, Color32, FontId, Pos2, Rect, RichText, Rounding, Shape, Stroke, Vec2,
};
use egui_plot::{Bar, BarChart, Line, Plot, PlotPoints};
use std::f32::consts::TAU;
use std::sync::{Arc, Mutex};

// ── Palette ─────────────────────────────────────────────────────────────────
const BG_TOP: Color32 = Color32::from_rgb(10, 12, 28);
const BG_BOTTOM: Color32 = Color32::from_rgb(22, 10, 38);
const PINK: Color32 = Color32::from_rgb(255, 72, 176);
const CYAN: Color32 = Color32::from_rgb(64, 220, 255);
const VIOLET: Color32 = Color32::from_rgb(150, 110, 255);
const LABEL: Color32 = Color32::from_rgb(135, 206, 250); // sky blue — readable on dark
const TEXT: Color32 = Color32::from_rgb(232, 234, 246);

fn rgba(c: Color32, a: u8) -> Color32 {
    Color32::from_rgba_unmultiplied(c.r(), c.g(), c.b(), a)
}

pub struct ReAnimateApp {
    poller: VisualizerPoller,
    state: Arc<Mutex<VisualizerState>>,
    spin: f32,
    last_time: f64,
    /// Track awaiting delete confirmation in the grid.
    pending_delete: Option<String>,
}

impl ReAnimateApp {
    pub fn new(cc: &eframe::CreationContext<'_>) -> Self {
        // Always dark: on a Windows light theme egui's defaults wash out the text.
        let mut visuals = egui::Visuals::dark();
        visuals.panel_fill = Color32::TRANSPARENT;
        visuals.window_fill = BG_TOP;
        visuals.extreme_bg_color = Color32::from_rgb(8, 10, 22);
        visuals.selection.bg_fill = rgba(PINK, 160);
        visuals.faint_bg_color = Color32::from_rgba_unmultiplied(60, 50, 110, 40); // grid stripes
        visuals.widgets.inactive.rounding = Rounding::same(8.0);
        visuals.widgets.hovered.rounding = Rounding::same(8.0);
        visuals.widgets.active.rounding = Rounding::same(8.0);
        visuals.widgets.inactive.weak_bg_fill = Color32::from_rgb(40, 30, 70);
        visuals.widgets.hovered.weak_bg_fill = Color32::from_rgb(70, 40, 110);
        visuals.widgets.active.weak_bg_fill = PINK;
        cc.egui_ctx.set_visuals(visuals);

        let url = std::env::var("REANIMATEFM_VIZ_URL").unwrap_or_else(|_| "http://127.0.0.1:3722".to_string());
        let poller = VisualizerPoller::new(&url);
        poller.start_polling();
        let state = poller.state.clone();
        Self { poller, state, spin: 0.0, last_time: 0.0, pending_delete: None }
    }
}

fn status_style(status: &str) -> (Color32, &'static str) {
    match status {
        "ready" => (Color32::from_rgb(80, 235, 140), "✅ READY"),
        "generating" => (Color32::from_rgb(255, 220, 70), "⚡ GENERATING"),
        "queued" => (LABEL, "⏳ QUEUED"),
        "capturing" => (Color32::from_rgb(255, 160, 60), "🎙 CAPTURING"),
        "failed" => (Color32::from_rgb(255, 95, 95), "❌ FAILED"),
        _ => (TEXT, "⬜ IDLE"),
    }
}

fn open_file(path: &str) {
    #[cfg(target_os = "windows")]
    let _ = std::process::Command::new("explorer").arg(path).spawn();
    #[cfg(target_os = "macos")]
    let _ = std::process::Command::new("open").arg(path).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let _ = std::process::Command::new("xdg-open").arg(path).spawn();
}

/// Open Explorer with `path` selected.
fn reveal_file(path: &str) {
    #[cfg(target_os = "windows")]
    let _ = std::process::Command::new("explorer").arg(format!("/select,{path}")).spawn();
    #[cfg(not(target_os = "windows"))]
    open_file(std::path::Path::new(path).parent().map(|p| p.to_string_lossy().to_string()).unwrap_or_default().as_str());
}

/// Small rounded count badge.
fn chip(ui: &mut egui::Ui, text: &str, color: Color32) {
    egui::Frame::none()
        .fill(rgba(color, 30))
        .rounding(9.0)
        .stroke(Stroke::new(1.0, rgba(color, 120)))
        .inner_margin(egui::Margin::symmetric(8.0, 1.0))
        .show(ui, |ui| ui.label(RichText::new(text).size(11.0).color(color)));
}

// ── Painting helpers ────────────────────────────────────────────────────────

/// Vertical two-color gradient filling `rect`.
fn gradient(painter: &egui::Painter, rect: Rect, top: Color32, bottom: Color32) {
    let mut mesh = Mesh::default();
    mesh.colored_vertex(rect.left_top(), top);
    mesh.colored_vertex(rect.right_top(), top);
    mesh.colored_vertex(rect.left_bottom(), bottom);
    mesh.colored_vertex(rect.right_bottom(), bottom);
    mesh.add_triangle(0, 1, 2);
    mesh.add_triangle(1, 2, 3);
    painter.add(Shape::mesh(mesh));
}

/// Soft radial glow: concentric translucent discs.
fn glow(painter: &egui::Painter, c: Pos2, radius: f32, color: Color32, strength: f32) {
    let steps = 14;
    for i in 0..steps {
        let t = i as f32 / steps as f32;
        let a = ((1.0 - t) * (1.0 - t) * 18.0 * strength) as u8;
        painter.circle_filled(c, radius * (0.25 + 0.75 * (1.0 - t)), rgba(color, a.max(1)));
    }
}

fn arc(painter: &egui::Painter, c: Pos2, r: f32, start: f32, sweep: f32, stroke: Stroke) {
    let n = 48;
    let pts: Vec<Pos2> = (0..=n)
        .map(|i| {
            let a = start + sweep * i as f32 / n as f32;
            c + Vec2::new(a.cos(), a.sin()) * r
        })
        .collect();
    painter.add(Shape::line(pts, stroke));
}

/// The ReAnimate vinyl: grooves, neon rim, pink label, rotating sheen.
fn vinyl(painter: &egui::Painter, c: Pos2, r: f32, angle: f32, level: f32, alpha: u8) {
    let a = |x: f32| ((x * alpha as f32) as u8).max(1);
    painter.circle_filled(c, r, Color32::from_rgba_unmultiplied(6, 6, 14, a(0.95)));
    // Grooves
    let grooves = (r / 5.0).clamp(6.0, 40.0) as i32;
    for i in 0..grooves {
        let rr = r * (0.42 + 0.55 * i as f32 / grooves as f32);
        painter.circle_stroke(c, rr, Stroke::new(1.0, rgba(Color32::WHITE, a(0.05))));
    }
    // Rotating sheen — two opposite highlight arcs
    for k in 0..2 {
        let start = angle + k as f32 * std::f32::consts::PI;
        for (i, w) in [(0.62, 0.35), (0.75, 0.25), (0.88, 0.18)] {
            arc(painter, c, r * i, start, w, Stroke::new(r * 0.035, rgba(CYAN, a(0.10 + 0.25 * level))));
        }
    }
    // Neon rim
    painter.circle_stroke(c, r, Stroke::new(2.0, rgba(PINK, a(0.55 + 0.45 * level))));
    painter.circle_stroke(c, r + 4.0, Stroke::new(1.0, rgba(VIOLET, a(0.35))));
    // Label
    painter.circle_filled(c, r * 0.36, rgba(PINK, a(0.85)));
    painter.circle_filled(c, r * 0.30, rgba(Color32::from_rgb(120, 30, 110), a(0.9)));
    // Label marker that spins with the record
    let m = c + Vec2::new(angle.cos(), angle.sin()) * r * 0.22;
    painter.circle_filled(m, r * 0.035, rgba(CYAN, a(1.0)));
    painter.circle_filled(c, r * 0.04, Color32::from_rgba_unmultiplied(10, 10, 20, a(1.0)));
}

/// Card container with a frosted-glass look.
fn card<R>(ui: &mut egui::Ui, title: &str, accent: Color32, add: impl FnOnce(&mut egui::Ui) -> R) -> R {
    egui::Frame::none()
        .fill(Color32::from_rgba_unmultiplied(18, 20, 40, 205))
        .rounding(14.0)
        .stroke(Stroke::new(1.0, rgba(accent, 70)))
        .inner_margin(egui::Margin::symmetric(14.0, 12.0))
        .show(ui, |ui| {
            ui.horizontal(|ui| {
                let (r, _) = ui.allocate_exact_size(Vec2::new(4.0, 14.0), egui::Sense::hover());
                ui.painter().rect_filled(r, 2.0, accent);
                ui.label(RichText::new(title).size(12.0).strong().color(LABEL));
            });
            ui.add_space(6.0);
            add(ui)
        })
        .inner
}

impl eframe::App for ReAnimateApp {
    fn clear_color(&self, _visuals: &egui::Visuals) -> [f32; 4] {
        egui::Rgba::from(BG_TOP).to_array()
    }

    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        ctx.request_repaint_after(std::time::Duration::from_millis(33));
        let state = self.state.lock().unwrap().clone();
        let f = &state.latest;
        let busy = matches!(f.job_status.as_str(), "capturing" | "queued" | "generating");
        let level = ((f.rms_db + 60.0) / 60.0).clamp(0.0, 1.0);

        // Record spin: one revolution per bar at the detected tempo (idle drift otherwise).
        let now = ctx.input(|i| i.time);
        let dt = (now - self.last_time).clamp(0.0, 0.1) as f32;
        self.last_time = now;
        let rev_per_sec = if f.bpm_estimate > 0.0 { f.bpm_estimate / 240.0 } else { 0.08 };
        self.spin = (self.spin + dt * rev_per_sec * TAU) % TAU;

        // ── Backdrop: gradient, grid, corner glows (whole window) ──────────
        let screen = ctx.screen_rect();
        let bg = ctx.layer_painter(egui::LayerId::background());
        gradient(&bg, screen, BG_TOP, BG_BOTTOM);
        let grid = rgba(VIOLET, 14);
        let mut x = screen.left();
        while x < screen.right() {
            bg.line_segment([Pos2::new(x, screen.top()), Pos2::new(x, screen.bottom())], Stroke::new(1.0, grid));
            x += 32.0;
        }
        let mut y = screen.top();
        while y < screen.bottom() {
            bg.line_segment([Pos2::new(screen.left(), y), Pos2::new(screen.right(), y)], Stroke::new(1.0, grid));
            y += 32.0;
        }
        glow(&bg, screen.left_top() + Vec2::new(120.0, 60.0), 360.0, PINK, 0.5 + level);
        glow(&bg, screen.right_bottom() - Vec2::new(140.0, 120.0), 420.0, CYAN, 0.4 + level * 0.6);

        // ── Header ──────────────────────────────────────────────────────────
        egui::TopBottomPanel::top("header")
            .frame(egui::Frame::none().fill(Color32::from_rgba_unmultiplied(8, 8, 20, 200)).inner_margin(egui::Margin::symmetric(16.0, 10.0)))
            .show_separator_line(false)
            .show(ctx, |ui| {
                ui.horizontal(|ui| {
                    // Logo mark
                    let (r, _) = ui.allocate_exact_size(Vec2::splat(40.0), egui::Sense::hover());
                    vinyl(ui.painter(), r.center(), 18.0, self.spin, level, 255);
                    ui.vertical(|ui| {
                        ui.label(RichText::new("ReAnimate FM").size(22.0).strong().color(TEXT));
                        ui.label(RichText::new("ANALOG SOUL  ·  AI VOICE").size(10.0).color(PINK));
                    });
                    ui.add_space(16.0);
                    let (dot, label) = if !state.connected {
                        (Color32::from_rgb(255, 90, 90), format!("● SERVER OFFLINE  ({})", self.poller.base_url()))
                    } else if f.capture_connected {
                        (Color32::from_rgb(80, 235, 140), format!("● LIVE · {}", f.mode.to_uppercase()))
                    } else {
                        (Color32::from_rgb(255, 160, 60), format!("● NO AUDIO · {}  (waiting for capture client)", f.mode.to_uppercase()))
                    };
                    egui::Frame::none()
                        .fill(rgba(dot, 28))
                        .rounding(12.0)
                        .stroke(Stroke::new(1.0, rgba(dot, 120)))
                        .inner_margin(egui::Margin::symmetric(10.0, 4.0))
                        .show(ui, |ui| ui.label(RichText::new(label).color(dot).size(13.0)));

                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        let pitch = if f.dominant_pitch_hz > 0.0 { format!("{:.0} Hz", f.dominant_pitch_hz) } else { "—".into() };
                        let bpm = if f.bpm_estimate > 0.0 { format!("{:.0}", f.bpm_estimate) } else { "—".into() };
                        for (k, v, c) in [("PITCH", pitch, CYAN), ("BPM", bpm, Color32::from_rgb(255, 220, 70))] {
                            egui::Frame::none()
                                .fill(Color32::from_rgba_unmultiplied(20, 20, 44, 220))
                                .rounding(10.0)
                                .stroke(Stroke::new(1.0, rgba(c, 90)))
                                .inner_margin(egui::Margin::symmetric(12.0, 4.0))
                                .show(ui, |ui| {
                                    ui.vertical_centered(|ui| {
                                        ui.label(RichText::new(v).size(20.0).strong().color(c));
                                        ui.label(RichText::new(k).size(9.0).color(LABEL));
                                    });
                                });
                            ui.add_space(6.0);
                        }
                    });
                });
            });

        // ── Bottom: generated tracks (data grid, resizable) ────────────────
        egui::TopBottomPanel::bottom("artifacts")
            .frame(egui::Frame::none().fill(Color32::from_rgba_unmultiplied(8, 8, 20, 215)).inner_margin(egui::Margin::symmetric(16.0, 10.0)))
            .show_separator_line(false)
            .resizable(true)
            .default_height(240.0)
            .min_height(120.0)
            .show(ctx, |ui| {
                let failed = state.artifacts.iter().filter(|a| a.status == "failed").count();
                let ready = state.artifacts.iter().filter(|a| a.status == "ready").count();
                ui.horizontal(|ui| {
                    let (r, _) = ui.allocate_exact_size(Vec2::new(4.0, 14.0), egui::Sense::hover());
                    ui.painter().rect_filled(r, 2.0, CYAN);
                    ui.label(RichText::new("GENERATED TRACKS").size(12.0).strong().color(LABEL));
                    chip(ui, &format!("{ready} ready"), Color32::from_rgb(80, 235, 140));
                    if failed > 0 {
                        chip(ui, &format!("{failed} failed"), Color32::from_rgb(255, 95, 95));
                    }
                    ui.with_layout(egui::Layout::right_to_left(egui::Align::Center), |ui| {
                        if failed > 0
                            && ui
                                .add(egui::Button::new(RichText::new(format!("🗑 Clear failed ({failed})")).color(TEXT)).fill(Color32::from_rgb(90, 30, 50)))
                                .on_hover_text("Delete every failed job")
                                .clicked()
                        {
                            self.poller.send(Command::ClearFailed);
                            if let Ok(mut s) = self.state.lock() {
                                s.artifacts.retain(|a| a.status != "failed");
                            }
                        }
                        if let Some(dir) = state.artifacts.iter().find_map(|a| a.mp3_path.clone().or(a.stem_original.clone())) {
                            if ui.button(RichText::new("📂 Output folder").color(TEXT)).clicked() {
                                if let Some(parent) = std::path::Path::new(&dir).parent() {
                                    open_file(&parent.to_string_lossy());
                                }
                            }
                        }
                    });
                });
                ui.add_space(6.0);

                if state.artifacts.is_empty() {
                    ui.label(RichText::new("No tracks yet — press ⏺ Generate.").color(TEXT));
                    return;
                }

                let mut delete: Option<String> = None;
                egui::ScrollArea::vertical().auto_shrink([false, false]).show(ui, |ui| {
                    egui::Grid::new("tracks_grid")
                        .striped(true)
                        .num_columns(8)
                        .spacing(Vec2::new(18.0, 6.0))
                        .min_row_height(30.0)
                        .show(ui, |ui| {
                            for h in ["", "STATUS", "CREATED", "SONG", "LOOP", "BPM", "DETAILS", "ACTIONS"] {
                                ui.label(RichText::new(h).size(10.5).strong().color(LABEL));
                            }
                            ui.end_row();

                            for art in &state.artifacts {
                                let (color, text) = status_style(&art.status);
                                let busy_row = matches!(art.status.as_str(), "capturing" | "queued" | "generating");

                                let (r, _) = ui.allocate_exact_size(Vec2::splat(24.0), egui::Sense::hover());
                                vinyl(ui.painter(), r.center(), 11.0, if busy_row { self.spin } else { 0.0 }, 0.3, 230);

                                ui.label(RichText::new(text).color(color).strong().size(12.5));
                                ui.label(RichText::new(art.created_label.clone().unwrap_or_else(|| art.created_at.chars().take(16).collect())).color(TEXT).size(12.5));
                                ui.label(RichText::new(art.duration_seconds.map(|d| format!("{d:.0} s")).unwrap_or_else(|| "—".into())).color(TEXT).size(12.5));
                                let loop_txt = match (art.loop_bars, art.loop_seconds) {
                                    (Some(b), Some(s)) if b > 0 => format!("{b} bars · {s:.1} s"),
                                    (_, Some(s)) => format!("{s:.1} s"),
                                    _ => "—".into(),
                                };
                                ui.label(RichText::new(loop_txt).color(TEXT).size(12.5));
                                ui.label(RichText::new(art.bpm.filter(|b| *b > 0.0).map(|b| format!("{b:.0}")).unwrap_or_else(|| "—".into())).color(Color32::from_rgb(255, 220, 70)).size(12.5));

                                let full = art.message.clone().unwrap_or_default();
                                let engine = art.engine.clone().unwrap_or_default();
                                let details = if engine.is_empty() { full.clone() } else { format!("{engine} · {full}") };
                                let short: String = if details.chars().count() > 46 { details.chars().take(45).collect::<String>() + "…" } else { details.clone() };
                                let dcolor = if art.status == "failed" { Color32::from_rgb(255, 170, 170) } else { LABEL };
                                ui.label(RichText::new(short).color(dcolor).size(11.5)).on_hover_text(details);

                                ui.horizontal(|ui| {
                                    if self.pending_delete.as_deref() == Some(art.job_id.as_str()) {
                                        ui.label(RichText::new("Delete track + stems?").color(Color32::from_rgb(255, 170, 170)).size(12.0));
                                        if ui.add(egui::Button::new(RichText::new("✔ Delete").color(TEXT)).fill(Color32::from_rgb(170, 40, 70))).clicked() {
                                            delete = Some(art.job_id.clone());
                                        }
                                        if ui.button(RichText::new("✖ Keep").color(TEXT)).clicked() {
                                            self.pending_delete = None;
                                        }
                                        return;
                                    }
                                    if busy_row {
                                        ui.spinner();
                                        return;
                                    }
                                    if let (Some(p), "ready") = (&art.mp3_path, art.status.as_str()) {
                                        if ui.add(egui::Button::new(RichText::new("▶ Play").color(TEXT)).fill(rgba(PINK, 150))).on_hover_text("Open the song in your player").clicked() {
                                            open_file(p);
                                        }
                                    }
                                    if let Some(stem) = art.stem_layer.as_ref().or(art.stem_original.as_ref()) {
                                        if ui.button(RichText::new("🎚 Stems").color(TEXT)).on_hover_text("Show the original + AI layer WAVs in Explorer").clicked() {
                                            reveal_file(stem);
                                        }
                                    }
                                    if ui.button(RichText::new("🗑").color(TEXT)).on_hover_text("Delete this track and its stems").clicked() {
                                        self.pending_delete = Some(art.job_id.clone());
                                    }
                                });
                                ui.end_row();
                            }
                        });
                });
                if let Some(id) = delete {
                    self.poller.send(Command::Delete(id.clone()));
                    self.pending_delete = None;
                    if let Ok(mut s) = self.state.lock() {
                        s.artifacts.retain(|a| a.job_id != id);
                    }
                }
            });

        // ── Main ────────────────────────────────────────────────────────────
        egui::CentralPanel::default()
            .frame(egui::Frame::none().inner_margin(egui::Margin::symmetric(16.0, 14.0)))
            .show(ctx, |ui| {
                ui.columns(3, |cols| {
                    // Col 0 — VU meter
                    card(&mut cols[0], "VU METER", PINK, |ui| {
                        ui.vertical_centered(|ui| {
                            let rms = f.rms_db;
                            let (rect, _) = ui.allocate_exact_size(Vec2::new(56.0, 190.0), egui::Sense::hover());
                            let p = ui.painter();
                            p.rect_filled(rect, 8.0, Color32::from_rgb(8, 8, 18));
                            // Segmented LED meter
                            let segs = 24;
                            let seg_h = rect.height() / segs as f32;
                            for i in 0..segs {
                                let t = (i as f32 + 0.5) / segs as f32;
                                let c = if t > 0.9 { Color32::from_rgb(255, 70, 90) } else if t > 0.7 { Color32::from_rgb(255, 210, 70) } else { Color32::from_rgb(60, 230, 150) };
                                let on = t <= level;
                                let r = Rect::from_min_size(
                                    Pos2::new(rect.left() + 6.0, rect.bottom() - (i + 1) as f32 * seg_h + 1.5),
                                    Vec2::new(rect.width() - 12.0, seg_h - 3.0),
                                );
                                p.rect_filled(r, 2.0, if on { c } else { rgba(c, 22) });
                            }
                            ui.label(RichText::new(format!("{rms:.1} dBFS")).size(13.0).strong().color(TEXT));
                        });
                    });

                    // Col 1 — Waveform + EQ
                    card(&mut cols[1], "WAVEFORM", CYAN, |ui| {
                        let pts: PlotPoints = if !state.waveform.is_empty() {
                            state.waveform.iter().enumerate().map(|(i, &v)| [i as f64, v as f64]).collect()
                        } else {
                            PlotPoints::from(vec![[0.0, 0.0], [1.0, 0.0]])
                        };
                        Plot::new("waveform")
                            .height(96.0)
                            .show_axes(false)
                            .show_grid(false)
                            .show_background(false)
                            .allow_drag(false)
                            .allow_zoom(false)
                            .allow_scroll(false)
                            .include_y(-1.0)
                            .include_y(1.0)
                            .show(ui, |pu| pu.line(Line::new(pts).color(CYAN).width(1.6).fill(0.0)));
                        ui.add_space(8.0);
                        ui.label(RichText::new("EQ BANDS   LOW · MID · HIGH").size(11.0).color(LABEL));
                        let bars = vec![
                            Bar::new(0.0, f.band_energy_low as f64).width(0.62).fill(PINK).name("Low (80 Hz)"),
                            Bar::new(1.0, f.band_energy_mid as f64).width(0.62).fill(VIOLET).name("Mid (2.5 kHz)"),
                            Bar::new(2.0, f.band_energy_high as f64).width(0.62).fill(CYAN).name("High (12 kHz)"),
                        ];
                        Plot::new("eq_bars")
                            .height(78.0)
                            .show_axes(false)
                            .show_grid(false)
                            .show_background(false)
                            .allow_drag(false)
                            .allow_zoom(false)
                            .allow_scroll(false)
                            .include_y(0.0)
                            .include_y(1.0)
                            .show(ui, |pu| pu.bar_chart(BarChart::new(bars)));
                    });

                    // Col 2 — Controls + job
                    card(&mut cols[2], "GENERATE", VIOLET, |ui| {
                        ui.horizontal(|ui| {
                            let gen = ui.add_enabled(
                                state.connected && !busy,
                                egui::Button::new(RichText::new("⏺  Generate").size(16.0).strong().color(Color32::WHITE))
                                    .fill(if state.connected && !busy { Color32::from_rgb(200, 40, 140) } else { Color32::from_rgb(60, 40, 70) })
                                    .rounding(10.0)
                                    .min_size(Vec2::new(132.0, 36.0)),
                            );
                            if gen.clicked() {
                                self.poller.send(Command::Start);
                            }
                            let stop = ui.add_enabled(
                                state.connected && busy,
                                egui::Button::new(RichText::new("■  Stop").size(16.0).color(TEXT)).rounding(10.0).min_size(Vec2::new(86.0, 36.0)),
                            );
                            if stop.clicked() {
                                self.poller.send(Command::Stop);
                            }
                        });
                        if let Some(msg) = &state.last_command {
                            ui.label(RichText::new(msg).size(11.0).color(LABEL));
                        }
                        ui.add_space(8.0);
                        let (sc, st) = status_style(&f.job_status);
                        egui::Frame::none()
                            .fill(rgba(sc, 18))
                            .inner_margin(12.0)
                            .rounding(12.0)
                            .stroke(Stroke::new(1.5, rgba(sc, 200)))
                            .show(ui, |ui| {
                                ui.vertical_centered(|ui| {
                                    ui.label(RichText::new(st).size(20.0).strong().color(sc));
                                    if f.job_status == "capturing" {
                                        ui.add(egui::ProgressBar::new(f.capture_progress).show_percentage().fill(Color32::from_rgb(255, 140, 60)));
                                    }
                                    if let Some(m) = &f.job_message {
                                        ui.label(RichText::new(m).size(12.0).color(TEXT));
                                    }
                                });
                            });
                        ui.add_space(8.0);
                        ui.label(RichText::new("LEVEL HISTORY").size(11.0).color(LABEL));
                        let rp: PlotPoints = state.history_rms.iter().enumerate().map(|(i, &v)| [i as f64, v as f64]).collect();
                        Plot::new("rms_history")
                            .height(60.0)
                            .show_axes(false)
                            .show_grid(false)
                            .show_background(false)
                            .allow_drag(false)
                            .allow_zoom(false)
                            .allow_scroll(false)
                            .include_y(-60.0)
                            .include_y(0.0)
                            .show(ui, |pu| pu.line(Line::new(rp).color(Color32::from_rgb(255, 180, 60)).width(1.5)));
                    });
                });

                // ── Hero: spinning record + wordmark in the remaining space ──
                let free = ui.available_rect_before_wrap();
                if free.height() > 70.0 {
                    let p = ui.painter_at(free);
                    let r = (free.height() * 0.42).min(free.width() * 0.2).max(28.0);
                    let wide = free.width() > free.height() * 2.2;
                    let c = if wide { Pos2::new(free.left() + free.width() * 0.32, free.center().y) } else { free.center() };
                    glow(&p, c, r * 2.2, PINK, 0.6 + level * 0.8);
                    vinyl(&p, c, r, self.spin, level, 235);
                    // Tonearm
                    let pivot = c + Vec2::new(r * 1.25, -r * 0.9);
                    let tip = c + Vec2::new(r * 0.45, -r * 0.3);
                    p.line_segment([pivot, tip], Stroke::new(r * 0.05, Color32::from_rgb(200, 205, 220)));
                    p.circle_filled(pivot, r * 0.1, Color32::from_rgb(70, 70, 95));
                    p.circle_stroke(pivot, r * 0.1, Stroke::new(1.0, rgba(CYAN, 160)));
                    p.rect_filled(Rect::from_center_size(tip, Vec2::splat(r * 0.11)), 2.0, PINK);
                    if wide {
                        let tx = c.x + r * 1.75;
                        let big = (r * 0.55).clamp(18.0, 54.0);
                        p.text(Pos2::new(tx, c.y - big * 0.55), Align2::LEFT_CENTER, "ReAnimate", FontId::proportional(big), TEXT);
                        p.text(Pos2::new(tx + big * 4.9, c.y - big * 0.55), Align2::LEFT_CENTER, "FM", FontId::proportional(big), PINK);
                        p.text(
                            Pos2::new(tx + 2.0, c.y + big * 0.25),
                            Align2::LEFT_CENTER,
                            "analog mixer  →  live features  →  AI track",
                            FontId::proportional((big * 0.32).max(11.0)),
                            LABEL,
                        );
                        let now_line = match f.job_status.as_str() {
                            "capturing" => "listening to the mixer…".to_string(),
                            "queued" | "generating" => "composing…".to_string(),
                            "ready" => "fresh track ready ▶".to_string(),
                            _ if f.capture_connected => format!("spinning at {:.0} BPM", f.bpm_estimate.max(0.0)),
                            _ => "waiting for audio".to_string(),
                        };
                        p.text(Pos2::new(tx + 2.0, c.y + big * 0.85), Align2::LEFT_CENTER, now_line, FontId::monospace((big * 0.28).max(11.0)), rgba(CYAN, 220));
                    }
                }
            });
    }
}
