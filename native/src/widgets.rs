use eframe::egui::*;
pub const WHITE: Color32 = Color32::WHITE;
pub const BLACK: Color32 = Color32::BLACK;
pub const LINE: Color32 = Color32::from_gray(20);
pub const DIM: Color32 = Color32::from_gray(138);
pub const MUTED: Color32 = Color32::from_gray(66);
pub const ACTIVE: Color32 = Color32::from_gray(46);
pub const BG: Color32 = Color32::from_gray(15);
pub const HOVER: Color32 = Color32::from_gray(28);
pub fn rect(x: f32, y: f32, w: f32, h: f32) -> Rect {
    Rect::from_min_size(pos2(x, y), vec2(w, h))
}
pub fn font(size: f32, weight: &str) -> FontId {
    FontId::new(
        size,
        match weight {
            "mono" => FontFamily::Monospace,
            "regular" => FontFamily::Proportional,
            _ => FontFamily::Name(weight.to_owned().into()),
        },
    )
}
pub fn setup(ctx: &Context) -> TextureHandle {
    let mut defs = FontDefinitions::default();
    for (name, bytes) in [
        (
            "regular",
            include_bytes!("../assets/inter400.ttf").as_slice(),
        ),
        (
            "medium",
            include_bytes!("../assets/inter500.ttf").as_slice(),
        ),
        ("bold", include_bytes!("../assets/inter600.ttf").as_slice()),
        ("mono", include_bytes!("../assets/mono.ttf").as_slice()),
    ] {
        defs.font_data
            .insert(name.into(), FontData::from_static(bytes).into());
        let family = font(12., name).family;
        let fallback = defs.families[&FontFamily::Proportional].clone();
        defs.families
            .entry(family)
            .or_insert(fallback)
            .insert(0, name.into());
    }
    ctx.set_fonts(defs);
    let mut style = Style {
        visuals: Visuals::dark(),
        ..Default::default()
    };
    style.interaction.tooltip_delay = 0.45;
    style.interaction.tooltip_grace_time = 0.15;
    style.visuals.panel_fill = BLACK;
    style.visuals.window_fill = Color32::from_gray(13);
    style.visuals.override_text_color = Some(WHITE);
    style.visuals.widgets.inactive.bg_fill = BG;
    style.visuals.widgets.active.bg_fill = ACTIVE;
    style.visuals.widgets.hovered.bg_fill = HOVER;
    style.visuals.selection.bg_fill = ACTIVE;
    style.visuals.extreme_bg_color = BG;
    style.spacing.scroll = style::ScrollStyle::thin();
    style.spacing.item_spacing = vec2(0., 0.);
    style.spacing.button_padding = vec2(8., 6.);
    style
        .text_styles
        .insert(TextStyle::Body, font(12., "regular"));
    style
        .text_styles
        .insert(TextStyle::Button, font(12., "medium"));
    ctx.set_style(style);
    texture(
        ctx,
        "icons",
        &image::load_from_memory(include_bytes!("../assets/icons.png"))
            .unwrap()
            .into_rgba8(),
    )
}
pub fn texture(ctx: &Context, name: &str, img: &image::RgbaImage) -> TextureHandle {
    ctx.load_texture(
        name,
        ColorImage::from_rgba_unmultiplied(
            [img.width() as usize, img.height() as usize],
            img.as_raw(),
        ),
        TextureOptions::LINEAR,
    )
}
pub fn line(ui: &Ui, a: Pos2, b: Pos2) {
    ui.painter().line_segment([a, b], (1., LINE));
}
pub fn icon(ui: &Ui, tex: &TextureHandle, n: usize, center: Pos2, color: Color32) {
    let count = tex.size()[0] as f32 / 48.;
    ui.painter().image(
        tex.id(),
        Rect::from_center_size(center, Vec2::splat(15.)),
        rect(n as f32 / count, 0., 1. / count, 1.),
        color,
    );
}
pub fn hit(ui: &mut Ui, r: Rect, sense: Sense) -> Response {
    let id = ui.next_auto_id();
    ui.skip_ahead_auto_ids(1);
    let res = ui.interact(r, id, sense);
    if sense.senses_drag() && res.has_focus() {
        // Arrow keys belong to the focused slider, crop handle or canvas.
        ui.memory_mut(|m| {
            m.set_focus_lock_filter(
                id,
                EventFilter {
                    horizontal_arrows: true,
                    vertical_arrows: true,
                    ..Default::default()
                },
            )
        });
    }
    if res.has_focus()
        && ui.data(|d| {
            d.get_temp::<bool>(Id::new("keyboard-focus"))
                .unwrap_or(false)
        })
    {
        ui.painter()
            .rect_stroke(r.expand(2.), 5., (1., WHITE), StrokeKind::Outside);
    }
    res
}
pub fn button(
    ui: &mut Ui,
    r: Rect,
    label: &str,
    glyph: Option<(&TextureHandle, usize)>,
    enabled: bool,
    bg: Color32,
) -> Response {
    let res = hit(
        ui,
        r,
        if enabled {
            Sense::click()
        } else {
            Sense::hover()
        },
    );
    let hover = res.hovered() && enabled;
    let fg = if !enabled {
        MUTED
    } else if bg == WHITE {
        BLACK
    } else {
        WHITE
    };
    ui.painter().rect_filled(
        r,
        if r.height() == 26. { 4. } else { 6. },
        if hover && bg != WHITE { HOVER } else { bg },
    );
    let font = font(if r.height() == 26. { 11. } else { 12. }, "medium");
    let text = ui.painter().layout_no_wrap(label.to_string(), font, fg);
    let mut x = r.center().x - text.size().x / 2.;
    if let Some((atlas, n)) = glyph {
        let space = if label.is_empty() { 15. } else { 21. };
        x -= space / 2.;
        icon(ui, atlas, n, pos2(x + 7.5, r.center().y), fg);
        x += space;
    }
    ui.painter()
        .with_clip_rect(r)
        .galley(pos2(x, r.center().y - text.size().y / 2.), text, fg);
    let name = if label.is_empty() {
        match glyph.map(|g| g.1) {
            Some(2) => "Undo",
            Some(3) => "Redo",
            Some(8) => "Adjust",
            Some(9) => "Crop and transform",
            Some(10) => "Retouch and local adjustments",
            Some(11) => "Zoom out",
            Some(12) => "Zoom in",
            Some(13) => "Fit to viewport",
            Some(22) => "Flip horizontally",
            Some(23) => "Flip vertically",
            Some(35) => "Unlock aspect ratio",
            Some(36) => "Lock aspect ratio",
            _ => label,
        }
    } else {
        label
    };
    res.widget_info(|| WidgetInfo::labeled(WidgetType::Button, enabled, name));
    res.on_hover_cursor(if enabled {
        CursorIcon::PointingHand
    } else {
        CursorIcon::NotAllowed
    })
}
pub fn row(ui: &mut Ui, h: f32) -> Rect {
    ui.allocate_space(vec2(ui.available_width(), h)).1
}
pub fn section(
    ui: &mut Ui,
    tex: &TextureHandle,
    n: usize,
    title: &str,
    enabled: bool,
    closed: &mut bool,
) -> bool {
    ui.add_space(10.);
    let r = row(ui, 22.);
    let open = section_header(ui, r, tex, n, title, enabled, closed);
    if open {
        ui.add_space(2.);
    }
    open
}
pub fn section_header(
    ui: &mut Ui,
    r: Rect,
    tex: &TextureHandle,
    n: usize,
    title: &str,
    enabled: bool,
    closed: &mut bool,
) -> bool {
    let res = hit(
        ui,
        r,
        if enabled {
            Sense::click()
        } else {
            Sense::hover()
        },
    );
    if res.clicked() {
        *closed = !*closed
    }
    let open = enabled && !*closed;
    res.widget_info(|| WidgetInfo::selected(WidgetType::Button, enabled, open, title));
    let fg = if enabled { WHITE } else { MUTED };
    if res.hovered() && enabled {
        ui.painter().rect_filled(r, 6., HOVER);
        ui.ctx().set_cursor_icon(CursorIcon::PointingHand)
    }
    icon(ui, tex, n, r.left_center() + vec2(7.5, 0.), fg);
    ui.painter().text(
        r.left_center() + vec2(23., 0.),
        Align2::LEFT_CENTER,
        title,
        font(12., "bold"),
        fg,
    );
    icon(
        ui,
        tex,
        if open { 20 } else { 19 },
        r.right_center() - vec2(7.5, 0.),
        MUTED,
    );
    open
}
pub fn end(ui: &mut Ui) {
    ui.add_space(10.);
    let r = row(ui, 1.);
    line(
        ui,
        r.left_center() - vec2(14., 0.),
        r.right_center() + vec2(14., 0.),
    )
}
pub fn title(ui: &mut Ui, label: &str) {
    ui.add_space(10.);
    ui.label(RichText::new(label).font(font(12., "bold")));
}
pub fn hint(ui: &mut Ui, label: &str) {
    ui.add_space(7.);
    ui.label(RichText::new(label).color(DIM).size(11.));
}
pub fn wide(ui: &mut Ui, label: &str) -> bool {
    ui.add_space(10.);
    let r = row(ui, 28.);
    button(ui, r, label, None, true, BG).clicked()
}
pub fn grid(ui: &mut Ui, names: &[&str], cols: usize, active: usize) -> Option<usize> {
    grid_enabled(ui, names, cols, active, |_| true)
}
pub fn grid_enabled(
    ui: &mut Ui,
    names: &[&str],
    cols: usize,
    active: usize,
    enabled: impl Fn(usize) -> bool,
) -> Option<usize> {
    let mut clicked = None;
    for (index, items) in names.chunks(cols).enumerate() {
        ui.add_space(6.);
        let w = (ui.available_width() - 6. * (cols - 1) as f32) / cols as f32;
        let labels: Vec<_> = items
            .iter()
            .map(|name| {
                ui.painter()
                    .layout(name.to_string(), font(11., "regular"), WHITE, w - 14.)
            })
            .collect();
        let h = labels.iter().map(|t| t.size().y + 16.).fold(30., f32::max);
        let area = row(ui, h);
        for (i, text) in labels.into_iter().enumerate() {
            let j = index * cols + i;
            let r = rect(area.left() + i as f32 * (w + 6.), area.top(), w, h);
            let on = enabled(j);
            let res = hit(ui, r, if on { Sense::click() } else { Sense::hover() }).on_hover_cursor(
                if on {
                    CursorIcon::PointingHand
                } else {
                    CursorIcon::NotAllowed
                },
            );
            if on && res.clicked() {
                clicked = Some(j)
            }
            ui.painter().rect_filled(
                r,
                6.,
                if active == j {
                    ACTIVE
                } else if on && res.hovered() {
                    HOVER
                } else {
                    BG
                },
            );
            if active == j {
                ui.painter()
                    .rect_stroke(r, 6., (1., Color32::from_gray(85)), StrokeKind::Inside);
            }
            ui.painter().galley_with_override_text_color(
                r.center() - text.size() / 2.,
                text,
                if on { WHITE } else { MUTED },
            );
            res.widget_info(|| WidgetInfo::selected(WidgetType::Button, on, active == j, items[i]));
        }
    }
    clicked
}
pub fn choice(ui: &mut Ui, label: &str, options: &[&str], value: &mut usize) {
    if !label.is_empty() {
        ui.add_space(10.);
        ui.colored_label(DIM, label);
    }
    if let Some(i) = grid(ui, options, if options.len() == 3 { 3 } else { 2 }, *value) {
        *value = i
    }
}
pub fn toggle(ui: &mut Ui, label: &str, value: &mut bool) {
    ui.add_space(8.);
    let r = row(ui, 26.);
    let res = hit(ui, r, Sense::click()).on_hover_cursor(CursorIcon::PointingHand);
    if res.clicked() {
        *value = !*value
    }
    if res.double_clicked() {
        *value = false
    }
    ui.painter().text(
        r.left_center(),
        Align2::LEFT_CENTER,
        label,
        font(12., "regular"),
        if res.hovered() { WHITE } else { DIM },
    );
    let track = Rect::from_center_size(r.right_center() - vec2(15., 0.), vec2(30., 16.));
    let k = ui.ctx().animate_bool_with_time(res.id, *value, 0.1);
    ui.painter()
        .rect_filled(track, 8., if *value { WHITE } else { HOVER });
    ui.painter().circle_filled(
        track.center() + vec2(k * 14. - 7., 0.),
        6.,
        if *value { BLACK } else { DIM },
    );
    res.widget_info(|| WidgetInfo::selected(WidgetType::Checkbox, true, *value, label));
}
pub fn cancel_drag(ctx: &Context) {
    if ctx.input(|i| i.pointer.primary_down() || i.pointer.primary_released()) {
        ctx.data_mut(|d| d.insert_temp(Id::new("cancel-drag"), true));
    }
}
pub fn drag_cancelled(ctx: &Context) -> bool {
    ctx.data(|d| {
        d.get_temp::<bool>(Id::new("cancel-drag"))
            .unwrap_or_default()
    })
}
pub fn slider(ui: &mut Ui, label: &str, v: &mut f64, min: f64, max: f64, default: f64) -> bool {
    let (unit, precision, page, speed) = match label {
        "Exposure" => (" EV", 2, 1., 50.),
        "Straighten" => ("°", 1, 5., 10.),
        "Pixel Size" => (" px", 0, 4., 8.),
        "Palette Size" => ("", 0, 4., 8.),
        "Random Seed" => ("", 0, 100., 1.),
        "Character Size" | "Block Size" => (" px", 0, 8., 3.),
        "Brush Size" => (" px", 0, 10., 1.),
        "Horizontal perspective" | "Vertical perspective" => ("%", 0, 10., 3.),
        _ => ("%", 0, 10., 2.),
    };
    let step = 10f64.powi(-precision);
    ui.add_space(8.);
    let r = row(ui, 38.);
    let p = r.min;
    let track = rect(p.x, p.y + 22., r.width(), 16.);
    let label_res = hit(ui, rect(p.x, p.y, r.width() - 70., 18.), Sense::click())
        .on_hover_text("Double-click to reset");
    let scrub = hit(
        ui,
        rect(r.right() - 70., p.y, 70., 18.),
        Sense::drag() - Sense::focusable_noninteractive(),
    )
    .on_hover_cursor(CursorIcon::ResizeHorizontal);
    let res = hit(ui, track, Sense::click_and_drag()).on_hover_cursor(CursorIcon::PointingHand);
    label_res
        .widget_info(|| WidgetInfo::labeled(WidgetType::Button, true, format!("Reset {label}")));

    let reset = label_res.double_clicked()
        || label_res.has_focus()
            && ui.input(|i| i.key_pressed(Key::Enter) || i.key_pressed(Key::Space));
    let pos = |n: f64| p.x + ((n - min) / (max - min)) as f32 * r.width();
    let cancel_id = res.id.with("cancel");
    let cancelled = ui.input(|i| i.pointer.primary_down() && i.key_pressed(Key::Escape));
    if cancelled {
        ui.data_mut(|d| d.insert_temp(cancel_id, true))
    }
    if !ui.input(|i| i.pointer.primary_down() || i.pointer.primary_released()) {
        ui.data_mut(|d| d.remove::<bool>(cancel_id));
    }
    let ignore =
        drag_cancelled(ui.ctx()) || ui.data(|d| d.get_temp::<bool>(cancel_id).unwrap_or(false));
    if reset {
        *v = default
    }
    if !ignore && (res.is_pointer_button_down_on() || res.clicked()) {
        res.request_focus();
        if let Some(pt) = res.interact_pointer_pos() {
            let off = ui.data_mut(|d| {
                *d.get_temp_mut_or_insert_with(res.id, || {
                    let d = pt.x - pos(*v);
                    if d.abs() <= 5. { d } else { 0. }
                })
            });
            *v = min + (max - min) * ((pt.x - off - p.x) / r.width()) as f64;
        }
    } else {
        ui.data_mut(|d| d.remove::<f32>(res.id))
    }
    if scrub.dragged() && !ignore {
        res.request_focus();
        let delta = scrub.drag_delta().x as f64
            * if ui.input(|i| i.modifiers.shift) {
                0.2
            } else {
                1.
            };
        *v = ui.data_mut(|d| {
            let n = d.get_temp_mut_or_insert_with(scrub.id, || *v);
            *n = (*n + delta / speed).clamp(min, max);
            *n
        });
    } else {
        ui.data_mut(|d| d.remove::<f64>(scrub.id))
    }
    if res.has_focus() {
        ui.input(|i| {
            for (key, amount) in [
                (Key::ArrowRight, step),
                (Key::ArrowUp, step),
                (Key::ArrowLeft, -step),
                (Key::ArrowDown, -step),
                (Key::PageUp, page),
                (Key::PageDown, -page),
                (Key::Home, min - *v),
                (Key::End, max - *v),
            ] {
                if i.key_pressed(key) {
                    *v += amount
                }
            }
        });
    }

    {
        let id = res.id;
        use accesskit::{Action, ActionData};
        ui.input(|input| {
            *v += step
                * (input.num_accesskit_action_requests(id, Action::Increment) as f64
                    - input.num_accesskit_action_requests(id, Action::Decrement) as f64);
            for req in input.accesskit_action_requests(id, Action::SetValue) {
                if let Some(ActionData::NumericValue(n)) = req.data
                    && n.is_finite()
                {
                    *v = n;
                }
            }
        });
    }
    let multiplier = 10f64.powi(precision);
    *v = ((*v * multiplier).round() / multiplier).clamp(min, max);
    if *v == 0. {
        *v = 0.
    }
    let thumb = pos(*v);
    let y = track.center().y;
    let modified = *v != default;
    let fg = if res.hovered() || scrub.hovered() || label_res.hovered() {
        WHITE
    } else {
        DIM
    };
    ui.painter().text(
        p + vec2(0., 9.),
        Align2::LEFT_CENTER,
        label,
        font(12., "regular"),
        fg,
    );
    let prefix = if *v > 0. && min < 0. { "+" } else { "" };
    ui.painter().text(
        pos2(r.right(), p.y + 9.),
        Align2::RIGHT_CENTER,
        format!("{prefix}{:.*}{unit}", precision as usize, *v),
        font(11., "mono"),
        if modified { WHITE } else { fg },
    );
    ui.painter().line_segment(
        [pos2(r.left(), y), pos2(r.right(), y)],
        (2., Color32::from_gray(36)),
    );
    ui.painter()
        .line_segment([pos2(pos(min.max(0.)), y), pos2(thumb, y)], (2., WHITE));
    ui.painter().circle_filled(
        pos2(thumb, y),
        if res.hovered() || res.dragged() {
            6.
        } else {
            5.
        },
        WHITE,
    );
    res.widget_info(|| WidgetInfo::slider(true, *v, label));
    {
        let id = res.id;
        ui.ctx().accesskit_node_builder(id, |n| {
            use accesskit::Action;
            n.set_min_numeric_value(min);
            n.set_max_numeric_value(max);
            n.set_numeric_value_step(step);
            n.set_numeric_value(*v);
            n.add_action(Action::SetValue);
            if *v < max {
                n.add_action(Action::Increment);
            }
            if *v > min {
                n.add_action(Action::Decrement);
            }
        });
    }
    reset
}
