use crate::{files, model::*, tone::Profile, widgets::*};
use eframe::egui::*;
use std::{path::Path, sync::Arc};
#[derive(Default)]
pub struct Panels {
    pub tool: usize,
    pub tab: usize,
    closed: [bool; 9],
    pub brush: Mask,
    settings: [Mask; 4],
    selections: [Option<std::sync::Weak<Mask>>; 4],
    pub source: Option<Arc<image::RgbaImage>>,
    pub rejected: bool,
    pub active: Option<usize>,
    pub donor: bool,
    pub show: bool,
    pub preview: Option<(Preset, f64)>,
    pub reference: Option<(String, Profile, Option<Profile>)>,
    pub request: bool,
    pub library: Vec<Preset>,
    pub broken: bool,
    stored: Option<Vec<u8>>,
    pub recover: bool,
    recoverable: bool,
    manage: bool,
    selected: usize,
    pub dialog: Option<usize>,
    pub name: String,
    colors: String,
    palette_model: Vec<[u8; 3]>,
    palette_error: bool,
}
impl Panels {
    pub fn load(dir: &Path) -> Self {
        let path = dir.join("presets.json");
        let mut s = Self::default();
        for (i, setting) in s.settings.iter_mut().enumerate() {
            setting.tool = i;
        }
        s.settings[3].feather = 30.;
        match files::read_optional(&path, files::MAX_LIBRARY) {
            Ok(Some(raw)) => {
                if let Ok(rows) = serde_json::from_slice::<Vec<serde_json::Value>>(&raw) {
                    if rows.len() > files::MAX_PRESETS {
                        s.broken = true;
                        return s;
                    }
                    let mut names = std::collections::HashSet::new();
                    for row in rows {
                        if let Ok(item) = serde_json::from_value::<Preset>(row)
                            && !item.name.is_empty()
                            && item.name == item.name.trim()
                            && item.name.encode_utf16().count() <= 48
                            && item.values.valid()
                            && names.insert(item.name.clone())
                        {
                            s.library.push(item);
                        } else {
                            s.recoverable = true;
                        }
                    }
                    s.broken = s.recoverable;
                } else {
                    s.broken = true;
                }
                s.stored = Some(raw);
            }
            Ok(None) => {}
            Err(_) => s.broken = true,
        }
        s
    }
    pub fn history_changed(&mut self) {
        self.palette_model.clear();
        self.palette_error = false;
        self.active = None;
        self.selections = Default::default();
    }
    fn switch_brush(&mut self, e: &Edits, i: usize) {
        self.settings[self.brush.tool] = self.brush.clone();
        self.selections[self.brush.tool] =
            self.active.and_then(|j| e.masks.get(j)).map(Arc::downgrade);
        self.active = self.selections[i]
            .take()
            .and_then(|weak| weak.upgrade())
            .and_then(|m| e.masks.iter().position(|v| Arc::ptr_eq(&m, v)));
        self.brush = self.settings[i].clone();
        self.donor = false;
        self.rejected = false;
    }
    pub fn view(&self, e: &Edits) -> Edits {
        let mut edit = e.clone();
        if let Some((p, k)) = &self.preview {
            edit.tone = e.tone.blend(&p.values, *k)
        }
        if self.tool == 2 && e.lab.displaces() {
            edit.lab = Lab::default()
        }
        edit
    }
    pub fn switch(&mut self, tool: usize, tab: usize) {
        if tool != self.tool || tab != self.tab {
            self.preview = None;
            self.donor = false;
        }
        self.tool = tool;
        self.tab = tab;
    }
    pub fn show(
        &mut self,
        ui: &mut Ui,
        tex: &TextureHandle,
        enabled: bool,
        e: &mut Edits,
        size: Size,
    ) {
        ui.add_space(4.);
        match (self.tool, self.tab) {
            (1, _) => self.geometry(ui, tex, &mut e.geo, size),
            (2, _) => self.retouch(ui, e),
            (_, 1) => self.presets(ui, tex, e),
            (_, 2) => self.lab(ui, tex, &mut e.lab, e.geo.size(size)),
            _ => self.tone(ui, tex, enabled, &mut e.tone),
        }
        ui.add_space(24.);
    }
    fn tone(&mut self, ui: &mut Ui, tex: &TextureHandle, enabled: bool, t: &mut Tone) {
        if section(ui, tex, 15, "Light & Tone", enabled, &mut self.closed[0]) {
            slider(ui, "Exposure", &mut t.exposure, -5., 5., 0.);
            slider(ui, "Brilliance", &mut t.brilliance, -100., 100., 0.);
            slider(ui, "Brightness", &mut t.brightness, -100., 100., 0.);
            slider(ui, "Contrast", &mut t.contrast, -100., 100., 0.);
            slider(ui, "Highlights", &mut t.highlights, -100., 100., 0.);
            slider(ui, "Shadows", &mut t.shadows, -100., 100., 0.);
            slider(ui, "Whites", &mut t.whites, -100., 100., 0.);
            slider(ui, "Blacks", &mut t.blacks, -100., 100., 0.);
        }
        end(ui);
        if section(ui, tex, 16, "Color", enabled, &mut self.closed[1]) {
            slider(ui, "Saturation", &mut t.saturation, -100., 100., 0.);
            slider(ui, "Vibrance", &mut t.vibrance, -100., 100., 0.);
            slider(ui, "Warmth", &mut t.warmth, -100., 100., 0.);
            slider(ui, "Tint", &mut t.tint, -100., 100., 0.);
            toggle(ui, "Black & White", &mut t.black_and_white);
        }
        end(ui);
        if section(
            ui,
            tex,
            17,
            "Detail & Effects",
            enabled,
            &mut self.closed[2],
        ) {
            slider(ui, "Sharpness", &mut t.sharpness, 0., 100., 0.);
            slider(ui, "Clarity / Structure", &mut t.clarity, 0., 100., 0.);
            slider(ui, "Noise Reduction", &mut t.noise_reduction, 0., 100., 0.);
            slider(ui, "Vignette", &mut t.vignette, -100., 100., 0.);
            slider(ui, "Grain", &mut t.grain, 0., 100., 0.);
            slider(ui, "Blur", &mut t.blur, 0., 100., 0.);
            slider(ui, "Halation", &mut t.halation, 0., 100., 0.);
            slider(ui, "Bloom", &mut t.bloom, 0., 100., 0.);
            slider(
                ui,
                "Chromatic Aberration",
                &mut t.chromatic_aberration,
                0.,
                100.,
                0.,
            );
        }
        end(ui);
        if section(ui, tex, 18, "Dithering", enabled, &mut self.closed[3]) {
            let d = &mut t.dither;
            toggle(ui, "Enable Dithering", &mut d.enabled);
            if d.enabled {
                hint(ui, "Preset");
                let presets = [(0, 0), (1, 0), (2, 0), (3, 0), (0, 1), (0, 2), (1, 3)];
                let active = presets
                    .iter()
                    .position(|v| {
                        *v == (d.method, d.palette) && d.size == 1. && d.intensity == 100.
                    })
                    .unwrap_or(99);
                if let Some(i) = grid(
                    ui,
                    &[
                        "Ordered (Bayer)",
                        "Floyd–Steinberg",
                        "Atkinson",
                        "Blue Noise",
                        "Monochrome",
                        "Game Boy",
                        "Retro 16-Color",
                    ],
                    3,
                    active,
                ) {
                    *d = Dither {
                        enabled: true,
                        method: presets[i].0,
                        palette: presets[i].1,
                        ..Default::default()
                    }
                }
                choice(
                    ui,
                    "Method",
                    &["Bayer", "Floyd–Steinberg", "Atkinson", "Blue Noise"],
                    &mut d.method,
                );
                choice(
                    ui,
                    "Palette",
                    &["4 Grays", "Black & White", "Game Boy", "Retro 16-Color"],
                    &mut d.palette,
                );
                slider(ui, "Pixel Size", &mut d.size, 1., 16., 1.);
                slider(ui, "Intensity", &mut d.intensity, 0., 100., 100.);
            }
        }
        end(ui);
    }
    fn geometry(&mut self, ui: &mut Ui, tex: &TextureHandle, g: &mut Geometry, size: Size) {
        ui.add_space(10.);
        let header = row(ui, 28.);
        let reset = rect(header.right() - 52., header.top(), 52., 28.);
        let mut heading = header.shrink2(vec2(0., 3.));
        heading.max.x = reset.left() - 8.;
        if g.aspect >= 6 {
            ui.painter().text(
                heading.right_center(),
                Align2::RIGHT_CENTER,
                RATIOS[g.aspect],
                font(11., "mono"),
                WHITE,
            );
            heading.max.x -= 36.;
        }
        let open = section_header(ui, heading, tex, 9, "Crop", true, &mut self.closed[4]);
        if button(
            ui,
            reset,
            "Reset",
            Some((tex, 5)),
            g.crop.is_some() || g.aspect != 0,
            Color32::TRANSPARENT,
        )
        .on_hover_text("Reset crop")
        .clicked()
        {
            g.crop = None;
            g.aspect = 0;
        }
        if open {
            ui.add_space(4.);
            if let Some(i) = grid(ui, &RATIOS[..6], 3, g.aspect) {
                g.select(size, i)
            }
        }
        end(ui);
        if section(ui, tex, 24, "Transform", true, &mut self.closed[5]) {
            ui.add_space(8.);
            let r = row(ui, 28.);
            for (i, (x, w, n, label, tip)) in [
                (0., 187., 21, "Rotate 90°", "Rotate 90° clockwise"),
                (193., 28., 22, "", "Flip horizontal"),
                (227., 28., 23, "", "Flip vertical"),
            ]
            .iter()
            .enumerate()
            {
                if button(
                    ui,
                    rect(r.left() + x, r.top(), *w, 28.),
                    label,
                    Some((tex, *n)),
                    true,
                    BG,
                )
                .on_hover_text(*tip)
                .clicked()
                {
                    g.transform(size, i)
                }
            }
            ui.add_space(2.);
            slider(ui, "Straighten", &mut g.straighten, -45., 45., 0.);
            slider(ui, "Vertical perspective", &mut g.vertical, -100., 100., 0.);
            slider(
                ui,
                "Horizontal perspective",
                &mut g.horizontal,
                -100.,
                100.,
                0.,
            );
        }
        end(ui);
    }
    fn lab(&mut self, ui: &mut Ui, tex: &TextureHandle, l: &mut Lab, size: Size) {
        if section(
            ui,
            tex,
            31,
            "Algorithmic Effects",
            true,
            &mut self.closed[6],
        ) {
            toggle(ui, "Pixel Sorting", &mut l.sorting);
            if l.sorting {
                choice(ui, "Sort Direction", &["Rows", "Columns"], &mut l.axis);
                choice(
                    ui,
                    "Sort By",
                    &["Brightness", "Hue", "Saturation"],
                    &mut l.key,
                );
                slider(ui, "Minimum Brightness", &mut l.threshold, 0., 100., 0.);
            }
            choice(
                ui,
                "Palette Quantization",
                &["Off", "Automatic", "Custom"],
                &mut l.quantization,
            );
            if l.quantization == 1 {
                slider(ui, "Palette Size", &mut l.count, 2., 16., 6.);
            }
            if l.quantization == 2 {
                hint(ui, "Custom colors");
                if self.palette_model != l.colors {
                    self.palette_model.clone_from(&l.colors);
                    self.palette_error = false;
                    self.colors = l
                        .colors
                        .iter()
                        .map(|[r, g, b]| format!("#{r:02x}{g:02x}{b:02x}"))
                        .collect::<Vec<_>>()
                        .join(", ")
                }
                let field = ui.add_sized(
                    [ui.available_width(), 28.],
                    TextEdit::singleline(&mut self.colors)
                        .hint_text("#RRGGBB, #RRGGBB")
                        .char_limit(256),
                );
                field.widget_info(|| {
                    WidgetInfo::labeled(WidgetType::TextEdit, true, "Custom palette colors")
                });
                if wide(ui, "Apply Palette")
                    || field.lost_focus() && ui.input(|i| i.key_pressed(Key::Enter))
                {
                    let mut colors = vec![];
                    self.palette_error = false;
                    for part in self
                        .colors
                        .split(|c: char| c == ',' || c.is_whitespace())
                        .filter(|s| !s.is_empty())
                    {
                        if let Some(n) = part
                            .strip_prefix('#')
                            .filter(|v| v.len() == 6)
                            .and_then(|s| u32::from_str_radix(s, 16).ok())
                        {
                            let [_, r, g, b] = n.to_be_bytes();
                            if !colors.contains(&[r, g, b]) {
                                colors.push([r, g, b]);
                                continue;
                            }
                        }
                        self.palette_error = true;
                    }
                    self.palette_error |= !(2..=16).contains(&colors.len());
                    if !self.palette_error {
                        l.colors = colors
                    }
                }
                if self.palette_error {
                    hint(
                        ui,
                        "Enter 2–16 distinct colors in #RRGGBB format, separated by commas.",
                    )
                }
            }
            toggle(ui, "Datamosh Simulation", &mut l.mosh);
            if l.mosh {
                slider(ui, "Datamosh Strength", &mut l.amount, 0., 100., 65.);
                slider(ui, "Block Size", &mut l.block, 4., 128., 24.);
            }
            toggle(ui, "Pixel Permutation", &mut l.permutation);
            if l.permutation {
                choice(
                    ui,
                    "Permutation Direction",
                    &["Right", "Left", "Down", "Up"],
                    &mut l.direction,
                );
                slider(ui, "Permutation Intensity", &mut l.intensity, 0., 100., 60.);
                slider(ui, "Random Seed", &mut l.seed, 0., 9999., 42.);
            }
        }
        end(ui);
        if section(ui, tex, 32, "Character Art", true, &mut self.closed[7]) {
            choice(
                ui,
                "Character Style",
                &[
                    "Off",
                    "ASCII Art",
                    "Unicode Braille",
                    "Unicode Blocks",
                    "ANSI Art",
                ],
                &mut l.character,
            );
            if l.character > 0 {
                let orig = l.cell_size(size);
                let mut n = orig;
                if slider(ui, "Character Size", &mut n, 8., 64., orig) {
                    l.cell = None
                } else if n != orig {
                    l.cell = Some(n)
                }
                if l.cell.is_none() {
                    hint(ui, "Auto")
                }
            }
        }
        end(ui);
        if section(ui, tex, 33, "Display Emulation", true, &mut self.closed[8]) {
            choice(
                ui,
                "Display Preset",
                &[
                    "Off",
                    "Macintosh 1-bit",
                    "Game Boy",
                    "CGA",
                    "EGA",
                    "Teletext",
                    "CRT",
                    "E-Ink",
                ],
                &mut l.display,
            );
            if l.display == 6 {
                slider(ui, "Phosphor Persistence", &mut l.persistence, 0., 100., 0.);
            }
        }
        end(ui);
    }
    fn retouch(&mut self, ui: &mut Ui, e: &mut Edits) {
        title(ui, "Retouch & Local");
        if e.lab.displaces() {
            hint(
                ui,
                "Lab is hidden so you can retouch pixels before they move. Adjust and Export show all effects.",
            )
        }
        if let Some(i) = grid(
            ui,
            &["Adjustment Brush", "Selective", "Healing", "Red-Eye"],
            2,
            self.brush.tool,
        ) {
            self.switch_brush(e, i);
        }
        end(ui);
        let tool = self.brush.tool;
        let items: Vec<_> = e
            .masks
            .iter()
            .enumerate()
            .filter(|(_, m)| m.tool == tool)
            .map(|(i, _)| i)
            .collect();
        if self.active.is_some_and(|i| !items.contains(&i)) {
            self.active = None
        }
        if !items.is_empty() {
            let name = if tool == 2 { "Stroke" } else { "Mask" };
            ui.add_space(10.);
            let mut active = self.active;
            ComboBox::from_id_salt("masks")
                .width(254.)
                .selected_text(
                    active
                        .and_then(|i| items.iter().position(|v| *v == i))
                        .map_or(format!("New {name}"), |i| format!("{name} {}", i + 1)),
                )
                .show_ui(ui, |ui| {
                    for (j, &i) in items.iter().enumerate() {
                        ui.selectable_value(&mut active, Some(i), format!("{name} {}", j + 1));
                    }
                });
            self.active = active;
            if let Some(j) = grid(
                ui,
                &[&format!("New {name}"), &format!("Delete {name}")],
                2,
                99,
            ) {
                if j == 1
                    && let Some(i) = self.active
                {
                    e.masks.remove(i);
                }
                self.active = None;
            }
        }
        if tool == 2 && wide(ui, "Set Source") {
            self.donor = true;
            self.rejected = false;
        }
        if tool == 2 && (self.brush.donor.is_none() || self.donor) {
            hint(
                ui,
                if self.rejected {
                    "That area is transparent. Choose another source."
                } else if self.donor {
                    "Click a clean area in the photo."
                } else {
                    "Set a source before painting."
                },
            )
        }
        if tool.is_multiple_of(2) {
            slider(ui, "Brush Size", &mut self.brush.diameter, 1., 512., 24.);
            slider(ui, "Feather", &mut self.brush.feather, 0., 100., 50.);
        }
        let current = self.active.map_or(&self.brush, |i| e.masks[i].as_ref());
        let before = [
            current.feather,
            current.exposure,
            current.saturation,
            current.blur,
            current.strength,
        ];
        let [
            mut feather,
            mut exposure,
            mut saturation,
            mut blur,
            mut strength,
        ] = before;
        if tool == 1 {
            slider(ui, "Feather", &mut feather, 0., 100., 50.);
        }
        if tool < 2 {
            slider(ui, "Exposure", &mut exposure, -5., 5., 0.);
        }
        if tool == 1 {
            slider(ui, "Saturation", &mut saturation, -100., 100., 0.);
            slider(ui, "Blur", &mut blur, 0., 100., 0.);
        }
        if tool == 3 {
            slider(ui, "Strength", &mut strength, 0., 100., 100.);
        }
        // Keep the stroke shared with history while painting unchanged controls.
        let after = [feather, exposure, saturation, blur, strength];
        if after != before {
            let m = if let Some(i) = self.active {
                Arc::make_mut(&mut e.masks[i])
            } else {
                &mut self.brush
            };
            [m.feather, m.exposure, m.saturation, m.blur, m.strength] = after;
        }
        toggle(ui, "Show Mask", &mut self.show);
        end(ui);
    }
    fn presets(&mut self, ui: &mut Ui, tex: &TextureHandle, e: &mut Edits) {
        let heading = |ui: &mut Ui, n, name: &str| {
            ui.add_space(10.);
            let r = row(ui, 22.);
            let text = ui
                .painter()
                .layout_no_wrap(name.into(), font(12., "bold"), WHITE);
            let start = r.right_center() - vec2(text.size().x, 0.);
            icon(ui, tex, n, start - vec2(16., 0.), DIM);
            ui.painter()
                .galley(start - vec2(0., text.size().y / 2.), text, WHITE);
            let label = hit(ui, r, Sense::hover());
            label.widget_info(|| WidgetInfo::labeled(WidgetType::Label, true, name));
        };
        heading(ui, 8, "Photographic");
        static CATALOG: std::sync::LazyLock<Vec<serde_json::Value>> =
            std::sync::LazyLock::new(|| {
                serde_json::from_str(include_str!("../assets/presets.json"))
                    .expect("built-in preset catalog")
            });
        let built = &*CATALOG;
        let labels: Vec<_> = built.iter().map(|v| v["name"].as_str().unwrap()).collect();
        let current = self
            .preview
            .as_ref()
            .and_then(|(p, _)| labels.iter().position(|v| *v == p.name))
            .unwrap_or(99);
        if let Some(i) = grid(ui, &labels, 2, current) {
            let mut values = serde_json::to_value(&e.tone).unwrap();
            for (key, v) in built[i]["values"].as_object().unwrap() {
                values[key] = v.clone()
            }
            self.preview = Some((
                Preset {
                    name: labels[i].into(),
                    values: serde_json::from_value(values).unwrap(),
                },
                100.,
            ))
        }
        end(ui);
        if let Some((p, k)) = &mut self.preview {
            title(ui, &format!("Preview · {}", p.name));
            slider(
                ui,
                if p.name == "Palette Transfer" {
                    "Transfer Strength"
                } else {
                    "Filter Intensity"
                },
                k,
                0.,
                100.,
                100.,
            );
            hint(ui, "Leaving Presets discards this preview.");
            if let Some(i) = grid(ui, &["Cancel", "Apply"], 2, 1) {
                if i == 1 {
                    e.tone = e.tone.blend(&p.values, *k)
                }
                self.preview = None
            }
            if !self.broken && wide(ui, "Save as Preset") {
                self.name.clear();
                self.dialog = Some(0)
            }
            end(ui)
        }
        heading(ui, 34, "My Presets");
        if self.recoverable {
            hint(
                ui,
                "Some saved presets are unreadable. Back up the library to keep editing the readable presets.",
            );
            self.recover = wide(ui, "Back Up and Recover Presets");
        } else if self.broken {
            hint(
                ui,
                "Could not read the preset library. The file has been kept.",
            );
        }
        {
            let names: Vec<_> = self.library.iter().map(|p| p.name.as_str()).collect();
            if let Some(i) = grid(ui, &names, 2, 99) {
                self.selected = i;
                self.preview = Some((self.library[i].clone(), 100.))
            }
            if !self.broken && self.preview.is_none() {
                if let Some(i) =
                    grid_enabled(ui, &["Create Preset", "Manage Presets"], 2, 99, |j| {
                        j == 0 || !names.is_empty()
                    })
                {
                    if i == 0 {
                        self.dialog = Some(0);
                        self.name.clear()
                    } else {
                        self.manage = !self.manage
                    }
                }
                if self.manage && !names.is_empty() {
                    ui.add_space(8.);
                    ComboBox::from_id_salt("library")
                        .width(254.)
                        .selected_text(names[self.selected])
                        .show_ui(ui, |ui| {
                            for (i, name) in names.iter().enumerate() {
                                ui.selectable_value(&mut self.selected, i, *name);
                            }
                        });
                    if let Some(j) = grid(ui, &OPERATIONS[1..], 2, 99) {
                        self.dialog = Some(j + 1);
                        self.name = names[self.selected].into();
                        if j == 1 {
                            while self.name.encode_utf16().count() > 43 {
                                self.name.pop();
                            }
                            self.name.push_str(" copy")
                        }
                    }
                }
            }
        }
        end(ui);
        heading(ui, 1, "Palette Transfer");
        if wide(
            ui,
            if self.reference.is_some() {
                "Change Reference"
            } else {
                "Choose Reference"
            },
        ) {
            self.request = true
        }
        if e.tone.transfer.is_some() && wide(ui, "Reset Palette Transfer") {
            e.tone.transfer = None;
            self.preview = None
        }
        if let Some((name, reference, source)) = &self.reference {
            hint(ui, &format!("Using {name}"));
            if let Some(j) = grid(ui, &["Palette Transfer", "Create Preset from Photo"], 2, 99) {
                let mut values = e.tone.clone();
                if j == 0 {
                    if let Some(source) = source {
                        values.transfer = Some(source.transfer(*reference))
                    } else {
                        return;
                    }
                } else {
                    values = reference.recipe()
                }
                self.preview = Some((
                    Preset {
                        name: if j == 0 {
                            "Palette Transfer".into()
                        } else {
                            "Preset from Photo".into()
                        },
                        values,
                    },
                    100.,
                ));
                ui.scroll_to_cursor(Some(Align::BOTTOM));
            }
        }
        end(ui)
    }
    pub fn reload_library(&mut self, dir: &Path) {
        let s = Self::load(dir);
        self.library = s.library;
        self.stored = s.stored;
        self.broken = s.broken;
        self.recoverable = s.recoverable;
        self.selected = 0;
        self.manage = false;
    }
    pub fn merge(&self, dir: &Path, entries: Vec<Preset>) -> anyhow::Result<(usize, usize)> {
        anyhow::ensure!(!self.broken, "Recover the native preset library first.");
        let mut next = self.library.clone();
        let total = entries.len();
        for p in entries {
            if !next.iter().any(|old| old.name == p.name) {
                next.push(p);
            }
        }
        let added = next.len() - self.library.len();
        if added != 0 {
            anyhow::ensure!(
                next.len() <= files::MAX_PRESETS
                    && serde_json::to_vec(&next)?.len() as u64 <= files::MAX_LIBRARY,
                "Preset library is full."
            );
            self.check_library(dir)?;
            files::save_json(&dir.join("presets.json"), &next)?;
        }
        Ok((added, total - added))
    }
    fn check_library(&self, dir: &Path) -> anyhow::Result<()> {
        let path = dir.join("presets.json");
        let matches = match &self.stored {
            None => !path.try_exists()?,
            Some(raw) => files::read_optional(&path, files::MAX_LIBRARY)?.as_ref() == Some(raw),
        };
        anyhow::ensure!(
            matches,
            "The library changed. Reopen the image and try again."
        );
        Ok(())
    }
    pub fn recover_presets(&mut self, dir: &Path) -> anyhow::Result<()> {
        use std::io::Write;
        anyhow::ensure!(self.recoverable, "Unsupported library format");
        self.check_library(dir)?;
        let mut backup = tempfile::Builder::new()
            .prefix("presets-backup-")
            .suffix(".json")
            .tempfile_in(dir)?;
        backup.write_all(self.stored.as_deref().unwrap_or_default())?;
        backup.as_file().sync_all()?;
        backup.keep()?;
        self.check_library(dir)?;
        files::save_json(&dir.join("presets.json"), &self.library)?;
        self.stored = Some(serde_json::to_vec(&self.library)?);
        self.recoverable = false;
        self.broken = false;
        Ok(())
    }
    pub fn save_preset(&mut self, dir: &Path, e: &Edits, index: usize) -> anyhow::Result<()> {
        anyhow::ensure!(!self.broken, "The preset library is read-only.");
        self.check_library(dir)?;
        let name = self.name.trim().to_owned();
        let values = self.view(e).tone;
        let mut next = self.library.clone();
        if index < 3 {
            anyhow::ensure!(
                !name.is_empty()
                    && name.encode_utf16().count() <= 48
                    && !next
                        .iter()
                        .enumerate()
                        .any(|(i, p)| (index != 1 || i != self.selected) && p.name == name),
                "Choose a unique name up to 48 characters."
            );
        }
        match index {
            0 => next.push(Preset { name, values }),
            1 => next[self.selected].name = name,
            2 => next.push(Preset {
                name,
                values: next[self.selected].values.clone(),
            }),
            3 => next[self.selected].values = values,
            _ => {
                next.remove(self.selected);
            }
        }
        anyhow::ensure!(
            next.len() <= files::MAX_PRESETS
                && serde_json::to_vec(&next)?.len() as u64 <= files::MAX_LIBRARY,
            "Preset library is full."
        );
        files::save_json(&dir.join("presets.json"), &next)?;
        self.selected = if matches!(index, 0 | 2) {
            next.len() - 1
        } else {
            self.selected.min(next.len().saturating_sub(1))
        };
        self.stored = Some(serde_json::to_vec(&next)?);
        self.library = next;
        Ok(())
    }
}
pub const OPERATIONS: [&str; 5] = [
    "Create Preset",
    "Rename",
    "Duplicate",
    "Update from Current",
    "Delete",
];

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn selection_survives_removal_from_other_tool() {
        let mut panels = Panels::load(tempfile::tempdir().unwrap().path());
        let mut edits = Edits::default();
        for tool in [0, 1, 1] {
            edits.masks.push(Arc::new(Mask {
                tool,
                ..Default::default()
            }));
        }
        panels.switch_brush(&edits, 1);
        panels.active = Some(1);
        panels.switch_brush(&edits, 0);
        edits.masks.remove(0);
        panels.switch_brush(&edits, 1);
        assert_eq!(panels.active, Some(0));
    }
}
