use crate::{model::*, panels::Panels, render::Projection, widgets::*};
use eframe::egui::*;
use std::sync::Arc;
#[derive(Default)]
pub struct View {
    pub geometry_ready: bool,
    pub before: bool,
    zoom: Option<f32>,
    offset: Vec2,
    stroke: Option<usize>,
    ellipse: Option<(usize, Point, Point, Point, usize)>,
    crop: Option<(Crop, Pos2, i32, i32)>,
}
fn arrow_step(event: &Event) -> Option<[f64; 2]> {
    let Event::Key {
        key,
        modifiers,
        pressed: true,
        ..
    } = event
    else {
        return None;
    };
    let step = if modifiers.shift { 10. } else { 1. };
    Some(match key {
        Key::ArrowLeft => [-step, 0.],
        Key::ArrowRight => [step, 0.],
        Key::ArrowUp => [0., -step],
        Key::ArrowDown => [0., step],
        _ => return None,
    })
}

fn crop_drag(
    [x, y, w, h]: Crop,
    bounds: Size,
    ratio: Option<f64>,
    [sx, sy]: [i32; 2],
    [dx, dy]: Point,
    keyboard: bool,
) -> Crop {
    let [bw, bh] = bounds.map(f64::from);
    let (x, y, w, h) = (x as f64, y as f64, w as f64, h as f64);
    if sx == 0 && sy == 0 {
        return [
            (x + dx).round().clamp(0., bw - w) as u32,
            (y + dy).round().clamp(0., bh - h) as u32,
            w as u32,
            h as u32,
        ];
    }
    if let Some(r) = ratio {
        let axis = |p: f64, n: f64, max: f64, dir: i32| {
            let center = p + (n / 2.).floor();
            let limit = match dir {
                -1 => p + n,
                1 => max - p,
                _ => (center * 2. + 1.).min((max - center) * 2.),
            };
            (limit, move |length: f64| match dir {
                -1 => p + n - length,
                1 => p,
                _ => center - (length / 2.).floor(),
            })
        };
        let (mx, ox) = axis(x, w, bw, sx);
        let (my, oy) = axis(y, h, bh, sy);
        let (a, b) = (dx * sx as f64, dy * sy as f64);
        if a.round() == 0. && b.round() == 0. {
            return [x as u32, y as u32, w as u32, h as u32];
        }
        // Pointer movement projects onto the diagonal. Keys move exactly one axis.
        let requested = if sx != 0 && sy != 0 && !keyboard {
            w + (a + b / r) / (1. + 1. / (r * r))
        } else if a != 0. {
            w + a
        } else {
            (h + b) * r
        };
        let width = requested.max(1.).max(r).min(mx).min(my * r);
        let (nw, nh) = (width.round().max(1.), (width / r).round().max(1.));
        return [ox(nw) as u32, oy(nh) as u32, nw as u32, nh as u32];
    }
    let l = if sx < 0 {
        (x + dx).round().clamp(0., x + w - 1.)
    } else {
        x
    };
    let t = if sy < 0 {
        (y + dy).round().clamp(0., y + h - 1.)
    } else {
        y
    };
    let r = if sx > 0 {
        (x + w + dx).round().clamp(x + 1., bw)
    } else {
        x + w
    };
    let b = if sy > 0 {
        (y + h + dy).round().clamp(y + 1., bh)
    } else {
        y + h
    };
    [l as u32, t as u32, (r - l) as u32, (b - t) as u32]
}
impl View {
    pub fn cancel(&mut self) {
        self.stroke = None;
        self.ellipse = None;
        self.crop = None;
        self.before = false
    }
    pub fn show(
        &mut self,
        ui: &mut Ui,
        tex: &TextureHandle,
        frame: Option<&TextureHandle>,
        size: Size,
        e: &mut Edits,
        panels: &mut Panels,
    ) -> bool {
        let area = ui.max_rect();
        let center = area.center() - vec2(0., 18.);
        let room = area.size() - vec2(56., 92.);
        let dimensions = if self.before {
            size
        } else if panels.tool == 1 {
            e.geo.bounds(size)
        } else {
            e.geo.size(size)
        };
        let [w, h] = dimensions.map(|n| n as f32);
        let fit = (room.x / w).min(room.y / h);
        let zoom = self.zoom.unwrap_or(fit);
        let mut open = false;
        if let Some(frame) = frame {
            let limit = ((vec2(w, h) * zoom - room) / 2.).max(Vec2::ZERO);
            self.offset = self.offset.clamp(-limit, limit);
            let r = Rect::from_center_size(center + self.offset, vec2(w, h) * zoom);
            ui.painter()
                .image(frame.id(), r, rect(0., 0., 1., 1.), WHITE);
            ui.painter()
                .rect_stroke(r, 0., (1., BG), StrokeKind::Outside);
            let response = hit(ui, r, Sense::click_and_drag());
            response.widget_info(|| {
                WidgetInfo::labeled(
                    WidgetType::Image,
                    true,
                    format!(
                        "Image preview, {} by {} pixels",
                        dimensions[0], dimensions[1]
                    ),
                )
            });
            let pan = self.before
                || panels.tool == 0
                || ui.input(|i| i.modifiers.alt || i.pointer.middle_down());
            if pan {
                if response.dragged() {
                    self.offset += response.drag_delta()
                }
                if response.hovered() && limit != Vec2::ZERO {
                    ui.ctx().set_cursor_icon(CursorIcon::Grab)
                }
                if response.has_focus() {
                    ui.input(|i| {
                        for (key, v) in [
                            (Key::ArrowLeft, Vec2::X),
                            (Key::ArrowRight, -Vec2::X),
                            (Key::ArrowUp, Vec2::Y),
                            (Key::ArrowDown, -Vec2::Y),
                        ] {
                            if i.key_pressed(key) {
                                self.offset += v * 40.
                            }
                        }
                    })
                }
            } else if panels.tool == 1 {
                if !drag_cancelled(ui.ctx()) {
                    self.cropping(ui, r, zoom, size, &mut e.geo)
                }
            } else {
                if self.geometry_ready && !drag_cancelled(ui.ctx()) {
                    self.retoucher(ui, r, size, e, panels, &response)
                }
            }
        } else {
            let time = ui.input(|i| i.time) as f32;
            for index in 0..13 {
                let j = index as f32;
                let amp = 4. - 2. * ((j - 6.) / 6.).powi(2);
                let d = -amp * ((time + j * 0.25) * std::f32::consts::PI / 3.2).cos();
                let base = center - vec2(48., 66.);
                let points = [
                    base + vec2(2., 24.),
                    base + vec2(26. + d, j * 4. - 24. + d),
                    base + vec2(70. + d, j * 4. + 24. + d),
                    base + vec2(94., 24.),
                ];
                ui.painter()
                    .add(epaint::CubicBezierShape::from_points_stroke(
                        points,
                        false,
                        Color32::TRANSPARENT,
                        (0.9, WHITE),
                    ));
            }
            ui.ctx()
                .request_repaint_after(std::time::Duration::from_millis(33));
            ui.painter().text(
                center + vec2(0., 2.),
                Align2::CENTER_CENTER,
                "Interference",
                font(18., "medium"),
                WHITE,
            );
            let r = Rect::from_center_size(center + vec2(0., 52.), vec2(116., 28.));
            open = button(ui, r, "Open Image", Some((tex, 1)), true, BG).clicked();
            ui.painter()
                .rect_stroke(r, 6., (1., HOVER), StrokeKind::Inside);
        }
        let enabled = frame.is_some();
        let width = if enabled { 282. } else { 232. };
        let hud = rect(
            area.center().x - width / 2.,
            area.bottom() - 54.,
            width,
            38.,
        );
        ui.painter()
            .rect_filled(hud, 19., Color32::from_rgba_unmultiplied(12, 12, 12, 220));
        ui.painter()
            .rect_stroke(hud, 19., (1., HOVER), StrokeKind::Inside);
        let mut x = hud.left() + 5.;
        let y = hud.top() + 5.;
        let min = fit.min(0.05);
        let max = (fit * 2.).max(16.);
        let mut next = zoom;
        if button(
            ui,
            rect(x, y, 28., 28.),
            "",
            Some((tex, 11)),
            enabled && zoom > min,
            Color32::TRANSPARENT,
        )
        .on_hover_text("Zoom out")
        .clicked()
        {
            next = (zoom / 1.25).max(min)
        }
        x += 32.;
        if enabled {
            let label = if zoom < 0.1 {
                format!("{:0.2}%", zoom * 100.)
            } else {
                format!("{:0.0}%", zoom * 100.)
            };
            let r = rect(x, y, 46., 28.);
            let reset = hit(ui, r, Sense::click());
            reset.widget_info(|| {
                WidgetInfo::labeled(WidgetType::Button, true, "Reset zoom to 100%")
            });
            if reset.on_hover_text("Reset zoom to 100%").clicked() {
                next = 1.;
                self.offset = Vec2::ZERO
            }
            ui.painter().text(
                r.center(),
                Align2::CENTER_CENTER,
                label,
                font(11., "mono"),
                WHITE,
            );
            x += 50.;
        }
        if button(
            ui,
            rect(x, y, 28., 28.),
            "",
            Some((tex, 12)),
            enabled && zoom < max,
            Color32::TRANSPARENT,
        )
        .on_hover_text("Zoom in")
        .clicked()
        {
            next = (zoom * 1.25).min(max)
        }
        if next != zoom {
            self.zoom = Some(next);
            self.offset *= next / zoom
        }
        x += 32.;
        if button(
            ui,
            rect(x, y, 28., 28.),
            "",
            Some((tex, 13)),
            enabled,
            Color32::TRANSPARENT,
        )
        .on_hover_text("Fit to viewport")
        .clicked()
        {
            self.zoom = None;
            self.offset = Vec2::ZERO
        }
        x += 36.;
        line(ui, pos2(x, y + 7.), pos2(x, y + 21.));
        x += 9.;
        let compare = button(
            ui,
            rect(x, y, hud.right() - x - 5., 28.),
            "Before / After",
            Some((tex, 14)),
            enabled,
            if self.before {
                ACTIVE
            } else {
                Color32::TRANSPARENT
            },
        );
        self.before = enabled
            && (compare.is_pointer_button_down_on()
                || compare.has_focus()
                    && ui.input(|i| i.key_down(Key::Space) || i.key_down(Key::Enter)));
        open
    }
    fn cropping(&mut self, ui: &mut Ui, r: Rect, zoom: f32, size: Size, g: &mut Geometry) {
        let frame = g.frame(size);
        let [x, y, w, h] = frame.map(|i| i as f32 * zoom);
        let c = Rect::from_min_size(r.min + vec2(x, y), vec2(w, h));
        let paint = ui.painter();
        for shade in [
            rect(r.left(), r.top(), r.width(), y),
            rect(r.left(), c.bottom(), r.width(), r.bottom() - c.bottom()),
            rect(r.left(), c.top(), x, h),
            rect(c.right(), c.top(), r.right() - c.right(), h),
        ] {
            paint.rect_filled(shade, 0., Color32::from_black_alpha(158));
        }
        paint.rect_stroke(c, 0., (1., WHITE), StrokeKind::Outside);
        for k in [1. / 3., 2. / 3.] {
            paint.vline(
                c.left() + w * k,
                c.y_range(),
                (1., Color32::from_white_alpha(158)),
            );
            paint.hline(
                c.x_range(),
                c.top() + h * k,
                (1., Color32::from_white_alpha(158)),
            );
        }
        for (sx, sy, label) in [
            (0, 0, "Move crop"),
            (-1, -1, "Resize crop top left"),
            (0, -1, "Resize crop top"),
            (1, -1, "Resize crop top right"),
            (1, 0, "Resize crop right"),
            (1, 1, "Resize crop bottom right"),
            (0, 1, "Resize crop bottom"),
            (-1, 1, "Resize crop bottom left"),
            (-1, 0, "Resize crop left"),
        ] {
            let p = c.center() + vec2(sx as f32 * w, sy as f32 * h) / 2.;
            let moving = sx == 0 && sy == 0;
            let area = if moving {
                c
            } else {
                Rect::from_center_size(p, Vec2::splat(20.))
            };
            let res = hit(ui, area, Sense::click_and_drag()).on_hover_cursor(if moving {
                CursorIcon::Move
            } else if sy == 0 {
                CursorIcon::ResizeHorizontal
            } else if sx == 0 {
                CursorIcon::ResizeVertical
            } else if sx == sy {
                CursorIcon::ResizeNwSe
            } else {
                CursorIcon::ResizeNeSw
            });
            res.widget_info(|| WidgetInfo::labeled(WidgetType::Button, true, label));
            if !moving {
                let handle = Rect::from_center_size(p, Vec2::splat(8.));
                ui.painter().rect_filled(handle, 0., WHITE);
                let stroke = if res.hovered() {
                    (2., Color32::from_rgb(59, 130, 246))
                } else {
                    (1., Color32::from_black_alpha(158))
                };
                ui.painter()
                    .rect_stroke(handle, 0., stroke, StrokeKind::Outside);
            }
            if res.is_pointer_button_down_on() || res.clicked() {
                res.request_focus();
            }
            if res.drag_started() {
                self.crop = Some((
                    frame,
                    ui.input(|i| i.pointer.press_origin()).unwrap_or(p),
                    sx,
                    sy,
                ))
            }
            if res.has_focus() && self.crop.is_none() {
                let bounds = g.bounds(size);
                ui.input(|input| {
                    for delta in input.events.iter().filter_map(arrow_step) {
                        let next =
                            crop_drag(g.frame(size), bounds, g.ratio(size), [sx, sy], delta, true);
                        g.crop = (next != [0, 0, bounds[0], bounds[1]]).then_some(next);
                    }
                });
            }
        }
        if let Some((frame, start, sx, sy)) = self.crop
            && let Some(p) = ui.input(|i| i.pointer.interact_pos())
        {
            let d = (p - start) / zoom;
            let next = crop_drag(
                frame,
                g.bounds(size),
                g.ratio(size),
                [sx, sy],
                [d.x as f64, d.y as f64],
                false,
            );
            let [w, h] = g.bounds(size);
            g.crop = (next != [0, 0, w, h]).then_some(next)
        }
        if !ui.input(|i| i.pointer.primary_down()) {
            self.crop = None
        }
    }
    fn retoucher(
        &mut self,
        ui: &mut Ui,
        r: Rect,
        size: Size,
        e: &mut Edits,
        panels: &mut Panels,
        res: &Response,
    ) {
        let map = Projection::new(size, &e.geo);
        let [x, y, w, h] = e.geo.frame(size).map(f64::from);
        let source = |pt: Pos2| {
            let p = (r.clamp(pt) - r.min) / r.size();
            map.source([x + p.x as f64 * w, y + p.y as f64 * h])
        };
        let view = |p: Point| {
            let [a, b] = map.frame(p);
            r.min + r.size() * vec2(((a - x) / w) as f32, ((b - y) / h) as f32)
        };
        if let Some(pt) = res.interact_pointer_pos() {
            if res.clicked() || res.drag_started() {
                let p = source(ui.input(|i| i.pointer.press_origin()).unwrap_or(pt));
                let visible = |center: Point| {
                    let radius = (panels.brush.diameter / 2.).max(0.75);
                    let [x, y] = center;
                    let Some(src) = panels.source.as_ref() else {
                        return false;
                    };
                    for j in (y - radius) as u32..((y + radius).ceil() as u32).min(src.height()) {
                        for i in (x - radius) as u32..((x + radius).ceil() as u32).min(src.width())
                        {
                            if (i as f64 + 0.5 - x).powi(2) + (j as f64 + 0.5 - y).powi(2)
                                <= radius * radius
                                && src[(i, j)][3] > 0
                            {
                                return true;
                            }
                        }
                    }
                    false
                };
                if panels.donor {
                    panels.rejected = !visible(p);
                    if !panels.rejected {
                        panels.brush.donor = Some(p);
                        panels.donor = false;
                    }
                } else if panels.brush.tool == 2 && !panels.brush.donor.is_some_and(visible) {
                    panels.rejected = panels.brush.donor.is_some();
                    panels.donor = true;
                } else {
                    let mut m = panels.brush.clone();
                    m.points = vec![p];
                    if m.tool == 0
                        && let Some(i) = panels.active
                        && let Some(existing) = e.masks.get_mut(i).filter(|a| a.tool == 0)
                    {
                        let old = Arc::make_mut(existing);
                        old.strokes.push(Arc::new(BrushStroke {
                            points: std::mem::take(&mut old.points),
                            diameter: old.diameter,
                            feather: old.feather,
                        }));
                        old.points = m.points;
                        old.diameter = m.diameter;
                        old.feather = m.feather;
                        self.stroke = Some(i);
                    } else {
                        let i = e.masks.len();
                        e.masks.push(Arc::new(m));
                        panels.active = Some(i);
                        self.stroke = Some(i);
                    }
                }
            }
            if let Some(i) = self.stroke
                && let Some(m) = e.masks.get_mut(i)
            {
                let p = source(pt);
                if m.points.last() != Some(&p) {
                    let m = Arc::make_mut(m);
                    if m.tool % 2 == 1 {
                        m.points.truncate(1)
                    }
                    m.points.push(p);
                }
            }
        }
        if !ui.input(|i| i.pointer.primary_down()) {
            self.stroke = None
        }
        let painter = ui.painter().with_clip_rect(r.intersect(ui.clip_rect()));
        if res.hovered()
            && let Some(p) = res.hover_pos()
        {
            ui.ctx().set_cursor_icon(CursorIcon::Crosshair);
            if panels.brush.tool.is_multiple_of(2) {
                painter.circle_stroke(
                    p,
                    panels.brush.diameter as f32 * r.width() / w as f32 / 2.,
                    (1., WHITE),
                );
            }
        }
        if let Some(p) = panels.brush.donor {
            painter.circle_stroke(view(p), 6., (1., WHITE));
        }
        if let Some(i) = panels.active
            && let Some(m) = e.masks.get_mut(i).filter(|m| m.tool % 2 == 1)
        {
            let [a, b] = m.points[0];
            let [u, v] = *m.points.last().unwrap();
            let center = [(a + u) / 2., (b + v) / 2.];
            for (handle, anchor) in [center, [a, b], [u, b], [u, v], [a, v]].iter().enumerate() {
                let pos = view(*anchor);
                let area = Rect::from_center_size(pos, Vec2::splat(14.));
                let drag = hit(ui, area, Sense::click_and_drag()).on_hover_cursor(if handle == 0 {
                    CursorIcon::Move
                } else if handle % 2 == 1 {
                    CursorIcon::ResizeNwSe
                } else {
                    CursorIcon::ResizeNeSw
                });
                drag.widget_info(|| {
                    WidgetInfo::labeled(
                        WidgetType::Button,
                        true,
                        [
                            "Move mask",
                            "Resize upper left",
                            "Resize upper right",
                            "Resize lower right",
                            "Resize lower left",
                        ][handle],
                    )
                });
                painter.circle_filled(pos, 3.5, WHITE);
                painter.circle_stroke(pos, 3.5, (1., BLACK));
                if drag.drag_started() {
                    drag.request_focus();
                    self.ellipse = Some((
                        i,
                        source(ui.input(|i| i.pointer.press_origin()).unwrap_or(pos)),
                        [a, b],
                        [u, v],
                        handle,
                    ))
                }
                let update = |m: &mut Arc<Mask>, start: Point, end: Point, dx: f64, dy: f64| {
                    let mut p = start;
                    let mut q = end;
                    if matches!(handle, 0 | 1 | 4) {
                        p[0] += dx
                    }
                    if matches!(handle, 0..=2) {
                        p[1] += dy
                    }
                    if matches!(handle, 0 | 2 | 3) {
                        q[0] += dx
                    }
                    if matches!(handle, 0 | 3 | 4) {
                        q[1] += dy
                    }
                    Arc::make_mut(m).points = vec![p, q]
                };
                if let Some((id, origin, start, end, key)) = self.ellipse
                    && id == i
                    && key == handle
                    && let Some(pt) = drag.interact_pointer_pos()
                {
                    let point = source(pt);
                    update(m, start, end, point[0] - origin[0], point[1] - origin[1]);
                }
                if drag.has_focus() {
                    ui.input(|input| {
                        for [dx, dy] in input.events.iter().filter_map(arrow_step) {
                            update(m, m.points[0], *m.points.last().unwrap(), dx, dy);
                        }
                    });
                }
            }
        }
        if !ui.input(|i| i.pointer.primary_down()) {
            self.ellipse = None
        }
        if let Some(m) = panels.active.and_then(|i| e.masks.get(i)) {
            let paint = |points: &[Point], diameter: f64, feather: f64| {
                let path: Vec<_> = points.iter().copied().map(view).collect();
                for (scale, color) in feather_layers(feather) {
                    let width = (diameter as f32 * r.width() / w as f32 * scale).max(1.);
                    if path.len() > 1 {
                        painter.add(Shape::line(path.clone(), (width, color)));
                    }
                    if let Some(&first) = path.first() {
                        painter.circle_filled(first, width / 2., color);
                    }
                    if path.len() > 1
                        && let Some(&last) = path.last()
                    {
                        painter.circle_filled(last, width / 2., color);
                    }
                }
            };
            if m.tool % 2 == 1 {
                let [a, b] = m.points[0];
                let [u, v] = *m.points.last().unwrap();
                for (scale, color) in feather_layers(m.feather) {
                    if !panels.show && scale != 1. {
                        continue;
                    }
                    let path = (0..64)
                        .map(|k| {
                            let (s, c) = (k as f64 * std::f64::consts::TAU / 64.).sin_cos();
                            view([
                                (a + u + (u - a) * c * scale as f64) / 2.,
                                (b + v + (v - b) * s * scale as f64) / 2.,
                            ])
                        })
                        .collect();
                    painter.add(Shape::convex_polygon(
                        path,
                        if panels.show {
                            color
                        } else {
                            Color32::TRANSPARENT
                        },
                        if scale == 1. {
                            Stroke::new(1_f32, WHITE)
                        } else {
                            Stroke::NONE
                        },
                    ));
                }
            } else if panels.show {
                for stroke in &m.strokes {
                    paint(&stroke.points, stroke.diameter, stroke.feather);
                }
                paint(&m.points, m.diameter, m.feather);
            }
        }
    }
}

fn feather_layers(feather: f64) -> impl Iterator<Item = (f32, Color32)> {
    let layers = if feather == 0. { 1 } else { 6 };
    (0..layers).map(move |i| {
        let scale = 1. - i as f32 / layers as f32 * feather as f32 / 100.;
        (
            scale,
            Color32::from_rgba_unmultiplied(68, 155, 255, if layers == 1 { 110 } else { 23 }),
        )
    })
}
