use crate::{
    files::{self, Input, Photo},
    model::*,
    panels::{OPERATIONS, Panels},
    render,
    tone::Profile,
    viewport::View,
    widgets::*,
};
use eframe::egui::*;
use image::RgbaImage;
use std::{
    path::PathBuf,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc,
    },
    time::{Duration, Instant},
};

struct FrameData {
    img: Arc<RgbaImage>,
    bins: [f32; 256],
}
impl FrameData {
    fn new(img: Arc<RgbaImage>) -> Self {
        Self {
            bins: render::histogram(&img),
            img,
        }
    }
    fn upload(self, ctx: &Context) -> Preview {
        Preview {
            texture: texture(ctx, "preview", &self.img),
            bins: self.bins,
        }
    }
}
struct Preview {
    texture: TextureHandle,
    bins: [f32; 256],
}
#[derive(Clone, Copy, Debug)]
enum Job {
    Open,
    Preview,
    Reference,
    Palette,
    Export,
    Import,
}

struct Loaded {
    photo: Arc<Photo>,
    original: FrameData,
    restored: anyhow::Result<(Edits, files::Document)>,
}
enum Event {
    Activate,
    Imported(anyhow::Result<String>),
    Failed(Job),
    Opened(anyhow::Result<Box<Loaded>>),
    Frame(u64, Box<FrameData>),
    Reference(u64, anyhow::Result<(String, Profile)>),
    Palette(u64, Option<Profile>),
    Exported(anyhow::Result<()>),
}
struct Output {
    share: bool,
    format: usize,
    fields: [String; 2],
    locked: bool,
    quality: f64,
}
impl Output {
    fn link(&mut self, axis: usize, original: Size) {
        if self.locked {
            self.fields[1 - axis] = self.fields[axis]
                .parse::<u32>()
                .ok()
                .filter(|n| *n > 0)
                .map(|n| {
                    (n as f64 * original[1 - axis] as f64 / original[axis] as f64)
                        .round()
                        .max(1.)
                        .to_string()
                })
                .unwrap_or_default()
        }
    }
}
pub struct Editor {
    ctx: Context,
    _activation: Option<notify::RecommendedWatcher>,
    icons: TextureHandle,
    dir: PathBuf,
    send: mpsc::Sender<Event>,
    receive: mpsc::Receiver<Event>,
    photo: Option<Arc<Photo>>,
    original: Option<Preview>,
    preview: Option<Preview>,
    history: History,
    panels: Panels,
    view: View,
    output: Option<Output>,
    dialog_error: String,
    last: Option<(Edits, bool, bool)>,
    rendering: bool,
    closing: bool,
    generation: u64,
    loading: bool,
    importing: bool,
    queued: Option<Input>,
    document: Option<files::Document>,
    menu_tab: Option<usize>,
    alt_used: bool,
    modal_focus: Option<Id>,
    modal_open: bool,
    error: bool,
    rendered: Option<(Geometry, bool)>,
    failed_frame: bool,
    reference: bool,
    cancel: Option<Arc<AtomicBool>>,
    notice: Option<(String, Instant)>,
    menu: bool,
    alt: bool,
    plain_v_down: bool,
    palette_input: Option<Edits>,
    preparing: bool,
}
impl Editor {
    pub fn new(ctx: &Context, dir: PathBuf) -> Self {
        #[cfg(target_os = "macos")]
        crate::macos::install(ctx);
        let (send, receive) = mpsc::channel();
        let session = send.clone();
        let wake = ctx.clone();
        let activation = files::watch_requests(&dir, move || {
            let _ = session.send(Event::Activate);
            wake.request_repaint();
        });
        if activation.is_err() {
            files::log(&dir, "activation_unavailable");
        }
        let _ = send.send(Event::Activate);
        let mut app = Self {
            _activation: activation.ok(),
            ctx: ctx.clone(),
            icons: setup(ctx),
            panels: Panels::load(&dir),
            dir,
            send,
            receive,
            photo: None,
            original: None,
            preview: None,
            history: History::default(),
            view: View::default(),
            output: None,
            dialog_error: String::new(),
            last: None,
            rendering: false,
            closing: false,
            generation: 0,
            loading: false,
            importing: false,
            queued: None,
            document: None,
            menu_tab: None,
            alt_used: false,
            modal_focus: None,
            modal_open: false,
            error: false,
            rendered: None,
            failed_frame: false,
            reference: false,
            cancel: None,
            notice: None,
            menu: false,
            alt: false,
            plain_v_down: false,
            palette_input: None,
            preparing: false,
        };
        if let Some(path) = std::env::args_os().nth(1) {
            app.open(Input::File(path.into()))
        }
        app
    }
    fn run(&self, job: Job, task: impl FnOnce() -> Event + Send + 'static) {
        let send = self.send.clone();
        let ctx = self.ctx.clone();
        let worker = std::thread::Builder::new()
            .name(format!("{job:?}"))
            .spawn(move || {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(task))
                    .unwrap_or(Event::Failed(job));
                let _ = send.send(result);
                ctx.request_repaint();
            });
        if worker.is_err() {
            let _ = self.send.send(Event::Failed(job));
            self.ctx.request_repaint();
        }
    }
    fn tell(&mut self, msg: impl ToString) {
        self.error = false;
        self.notice = Some((msg.to_string(), Instant::now()));
    }
    fn warn(&mut self, msg: impl ToString) {
        self.tell(msg);
        self.error = true;
    }
    fn import_profile(&mut self) {
        if self.importing || self.loading {
            return;
        }
        let mut picker = rfd::FileDialog::new()
            .set_title("Close Electron, then select its Interference 0.1 profile folder");
        if let Some(base) = directories::BaseDirs::new() {
            picker = picker.set_directory(base.config_dir());
        }
        let Some(root) = picker.pick_folder() else {
            return;
        };
        self.importing = true;
        let dir = self.dir.clone();
        self.run(Job::Import, move || {
            Event::Imported(crate::legacy::import(&root, &dir))
        });
    }
    fn choose(&mut self) {
        if !self.loading
            && let Some(path) = files::pick()
        {
            self.open(Input::File(path))
        }
    }
    fn open(&mut self, input: Input) {
        if self.loading || self.importing || self.output.is_some() || self.panels.dialog.is_some() {
            self.queued = Some(input);
            return;
        }
        self.loading = true;
        let dir = self.dir.clone();
        self.run(Job::Open, move || {
            Event::Opened(files::open(input, &dir).map(|p| {
                let preview = p.preview.clone();
                Box::new(Loaded {
                    restored: p.restore(),
                    photo: Arc::new(p),
                    original: FrameData::new(preview),
                })
            }))
        })
    }
    fn accept(&mut self) {
        while let Ok(event) = self.receive.try_recv() {
            match event {
                Event::Imported(result) => {
                    self.importing = false;
                    self.panels.reload_library(&self.dir);
                    self.warn(result.unwrap_or_else(|e| {
                        format!("Import stopped. Existing entries are protected. {e}")
                    }));
                }
                Event::Activate => {
                    let requests = match files::requests(&self.dir) {
                        Ok(r) if r.is_empty() => continue,
                        Ok(r) => r,
                        Err(err) => {
                            self.warn(err);
                            continue;
                        }
                    };
                    if let Some(path) = requests.into_iter().flatten().next_back() {
                        self.open(Input::File(path));
                    }
                    self.ctx
                        .send_viewport_cmd(ViewportCommand::Minimized(false));
                    self.ctx.send_viewport_cmd(ViewportCommand::Focus);
                }
                Event::Failed(job) => {
                    match job {
                        Job::Import => self.importing = false,
                        Job::Open => self.loading = false,
                        Job::Preview => {
                            self.rendering = false;
                            self.last = None;
                            self.failed_frame = true;
                        }
                        Job::Reference => self.reference = false,
                        Job::Palette => self.preparing = false,
                        Job::Export => self.cancel = None,
                    }
                    files::log(&self.dir, "worker_failed");
                    self.warn(format!("{job:?} failed. Please try again."));
                }
                Event::Opened(result) => {
                    self.loading = false;
                    match result {
                        Err(err) => {
                            files::log(&self.dir, "open_failed");
                            self.warn(format!("Could not open image. {err}"));
                        }
                        Ok(loaded) => {
                            let Loaded {
                                photo,
                                original,
                                restored,
                            } = *loaded;
                            self.document = None;
                            self.rendered = None;
                            self.failed_frame = false;
                            self.generation += 1;
                            self.history = History::default();
                            self.view = View::default();
                            self.panels = Panels::load(&self.dir);
                            self.panels.source = Some(photo.image.clone());
                            self.palette_input = None;
                            self.last = None;
                            self.preview = None;
                            self.original = Some(original.upload(&self.ctx));
                            self.notice = None;
                            match restored {
                                Ok((e,document)) => {
                                    self.document=Some(document);
                                    if e != Edits::default() {
                                        self.tell("Saved edits restored")
                                    }
                                    self.history.current = e
                                }
                                Err(_) => {
                                    self.warn("Saved edits could not be read. They are protected. Use Save as Copy.")
                                }
                            }
                            self.photo = Some(photo);
                        }
                    }
                }
                Event::Frame(id, frame) => {
                    self.rendering = false;
                    if self.generation == id && self.last.as_ref() == Some(&self.render_key()) {
                        self.rendered = self.last.as_ref().map(|(e, c, _)| (e.geo.clone(), *c));
                        self.preview = Some(frame.upload(&self.ctx))
                    }
                }
                Event::Reference(id, result) => {
                    self.reference = false;
                    if id == self.generation {
                        match result {
                            Ok((name, profile)) => {
                                self.panels.reference = Some((name, profile, None));
                                self.palette_input = None;
                            }
                            Err(e) => self.warn(e),
                        }
                    }
                }
                Event::Palette(id, profile) => {
                    self.preparing = false;
                    if id == self.generation
                        && self.palette_input.is_some()
                        && let Some((_, _, source)) = &mut self.panels.reference
                    {
                        *source = profile;
                        if source.is_none() {
                            self.warn("The open image has no visible pixels.");
                        }
                    }
                }
                Event::Exported(result) => {
                    self.cancel = None;
                    match result {
                        Ok(()) => self.tell("Copy saved"),
                        Err(e) => {
                            files::log(&self.dir, "export_incomplete");
                            self.warn(e)
                        }
                    }
                }
            }
        }
    }
    fn render_key(&self) -> (Edits, bool, bool) {
        (
            self.panels.view(&self.history.current),
            self.panels.tool == 1,
            self.history.start.is_some()
                || self.panels.preview.is_some() && self.ctx.input(|i| i.pointer.primary_down()),
        )
    }
    fn schedule(&mut self) {
        if !self.loading
            && let Some(input) = self.queued.take()
        {
            self.open(input);
        }

        let Some(photo) = self.photo.clone() else {
            return;
        };
        if std::mem::take(&mut self.panels.request)
            && !self.reference
            && let Some(path) = files::pick()
        {
            self.reference = true;
            let id = self.generation;
            self.run(Job::Reference, move || {
                Event::Reference(
                    id,
                    files::reference(&path).map(|p| {
                        (
                            path.file_name()
                                .unwrap_or_default()
                                .to_string_lossy()
                                .to_string(),
                            p,
                        )
                    }),
                )
            })
        }
        if std::mem::take(&mut self.panels.recover) {
            match self.panels.recover_presets(&self.dir) {
                Ok(()) => self.tell("Preset library backed up and recovered"),
                Err(err) => self.warn(err),
            }
        }
        if self.panels.reference.is_some()
            && self.panels.tab == 1
            && self.panels.tool == 0
            && self.history.start.is_none()
            && !self.preparing
        {
            let mut edit = self.history.current.clone();
            edit.lab = Lab::default();
            let t = &mut edit.tone;
            t.transfer = None;
            t.dither = Dither::default();
            t.sharpness = 0.;
            t.clarity = 0.;
            t.noise_reduction = 0.;
            t.vignette = 0.;
            t.grain = 0.;
            t.blur = 0.;
            t.halation = 0.;
            t.bloom = 0.;
            t.chromatic_aberration = 0.;
            if self.palette_input.as_ref() != Some(&edit) {
                let id = self.generation;
                let source = photo.clone();
                self.palette_input = Some(edit.clone());
                self.preparing = true;
                if let Some((_, _, current)) = &mut self.panels.reference {
                    *current = None;
                }
                self.run(Job::Palette, move || {
                    let profile = if edit == Edits::default() {
                        source.profile
                    } else {
                        let base = render::render(&source.image, &edit, source.size(), false);
                        Profile::analyze(&base)
                    };
                    Event::Palette(id, profile)
                });
            }
        }
        if self.rendering {
            return;
        }
        let key = self.render_key();
        if self.failed_frame {
            if !self.ctx.input(|i| {
                i.pointer.any_pressed()
                    || i.events
                        .iter()
                        .any(|e| matches!(e, eframe::egui::Event::Key { pressed: true, .. }))
            }) {
                return;
            }
            self.failed_frame = false;
        }
        if self.last.as_ref() == Some(&key) {
            return;
        }
        let (e, crop, draft) = key.clone();
        self.last = Some(key);
        if e == Edits::default() {
            self.rendered = None;
            self.preview = None;
            return;
        }
        self.rendering = true;
        let id = self.generation;
        self.run(Job::Preview, move || {
            let src = if draft {
                photo.live_source(&e)
            } else {
                &photo.image
            };
            let mut pixels = render::render(src, &e, photo.size(), crop);
            let size = render::size(&pixels);
            let target = render::fit(size, 2560);
            if size != target {
                pixels = render::resize(&pixels, target)
            }
            let bins = if crop {
                let frame = render::scaled_crop(
                    e.geo.frame(photo.size()),
                    e.geo.bounds(photo.size()),
                    target,
                );
                render::selection_histogram(&pixels, frame)
            } else {
                render::histogram(&pixels)
            };
            Event::Frame(
                id,
                Box::new(FrameData {
                    img: Arc::new(pixels),
                    bins,
                }),
            )
        })
    }
    fn output(&mut self, share: bool) {
        if let Some(p) = &self.photo
            && self.cancel.is_none()
            && !self.loading
            && self.history.start.is_none()
            && self.panels.preview.is_none()
        {
            let size = self.history.current.geo.size(p.size());
            self.output = Some(Output {
                share,
                fields: size.map(|n| n.to_string()),
                format: 0,
                locked: true,
                quality: 92.,
            });
            self.dialog_error.clear();
        }
    }
    fn undo(&mut self, redo: bool) {
        self.panels.preview = None;
        self.panels.active = None;
        self.view.cancel();
        if self.history.start.is_some() {
            cancel_drag(&self.ctx);
        }
        self.history.step(redo);
        self.panels.history_changed();
    }
    fn shortcuts(&mut self) {
        let ctx = self.ctx.clone();
        // egui-winit consumes a paste key-down even when the clipboard has only an
        // image. Match the orphan release so releasing Ctrl before V also works.
        let paste = ctx.input(|i| {
            let mut paste = false;
            for ev in &i.events {
                if let eframe::egui::Event::Key {
                    key: Key::V,
                    pressed,
                    ..
                } = ev
                {
                    if !pressed && !self.plain_v_down {
                        paste = true;
                    }
                    self.plain_v_down = *pressed;
                }
            }
            paste && i.focused && !cfg!(target_os = "macos")
        });
        if self.importing || self.output.is_some() || self.panels.dialog.is_some() {
            return;
        }
        if ctx.input(|i| i.key_pressed(Key::Escape)) {
            if let Some(c) = &self.cancel {
                c.store(true, Ordering::Release)
            }
            if self.history.start.is_some() {
                cancel_drag(&self.ctx);
                self.history.cancel();
                self.panels.history_changed();
            }
            self.panels.preview = None;
            self.panels.donor = false;
            self.view.cancel();
            self.notice = None;
            self.menu = false;
            return;
        }
        let alt = ctx.input(|i| i.modifiers.alt);
        if self.alt && !alt {
            if !self.alt_used {
                self.menu = !self.menu;
                self.menu_tab = None;
            }
            self.alt_used = false;
        }
        self.alt = alt;
        if let Some(path) = ctx.input(|i| i.raw.dropped_files.first().and_then(|f| f.path.clone()))
        {
            self.open(Input::File(path))
        }
        let editing_text = ctx
            .memory(|m| m.focused())
            .is_some_and(|id| TextEdit::load_state(&ctx, id).is_some());
        if paste && !editing_text {
            self.open(Input::Clipboard)
        }
        // A whole chord may arrive between frames. The frame's modifiers
        // then describe the release, not the original key press.
        let presses = ctx.input(|i| {
            i.events
                .iter()
                .filter_map(|event| match event {
                    eframe::egui::Event::Key {
                        key,
                        physical_key,
                        modifiers,
                        pressed: true,
                        repeat: false,
                        ..
                    } => Some((physical_key.unwrap_or(*key), *key, *modifiers)),
                    _ => None,
                })
                .collect::<Vec<_>>()
        });
        for (code, key, mods) in presses {
            if self.output.is_some() {
                break;
            }
            if mods.alt
                && !mods.command
                && let Some(tab) = [Key::F, Key::E, Key::V].iter().position(|k| *k == code)
            {
                self.menu = true;
                self.menu_tab = Some(tab);
                self.alt_used = alt;
                continue;
            }
            if key == Key::F11 {
                ctx.send_viewport_cmd(ViewportCommand::Fullscreen(
                    !ctx.input(|i| i.viewport().fullscreen.unwrap_or(false)),
                ));
            } else if mods.command && !mods.alt {
                match (code, mods.shift) {
                    (Key::O, false) => self.choose(),
                    (Key::E, false) => self.output(false),
                    (Key::S, true) => self.output(true),
                    _ if (code == Key::Z || key == Key::Z)
                        && !editing_text
                        && self.photo.is_some() =>
                    {
                        self.undo(mods.shift)
                    }
                    _ => {}
                }
            } else if mods.is_none()
                && !editing_text
                && self.photo.is_some()
                && let Some(tool) = [Key::A, Key::C, Key::B].iter().position(|k| *k == code)
            {
                self.panels.switch(tool, self.panels.tab)
            }
        }
    }
    fn frame(&self) -> Option<&Preview> {
        if self.view.before {
            self.original.as_ref()
        } else {
            self.preview.as_ref().or(self.original.as_ref())
        }
    }
    fn top(&mut self, ui: &mut Ui, w: f32, size: Size) {
        let enabled = self.photo.is_some();
        let none = Color32::TRANSPARENT;
        if button(
            ui,
            rect(12., 8., 68., 28.),
            "Open",
            Some((&self.icons, 0)),
            true,
            BG,
        )
        .clicked()
        {
            self.choose()
        }
        let left = w / 2. - 140.;
        if let Some(photo) = &self.photo {
            let [a, b] = if self.view.before {
                size
            } else {
                self.history.current.geo.size(size)
            };
            let resolution = format!("{a} × {b}");
            let width = ui
                .painter()
                .layout_no_wrap(resolution.clone(), font(10., "mono"), DIM)
                .size()
                .x;
            let r = rect(92., 8., (left - 110. - width).max(0.), 28.);
            let text = ui
                .painter()
                .layout_no_wrap(photo.name.clone(), font(12., "regular"), WHITE);
            let len = text.size().x.min(r.width());
            ui.painter().with_clip_rect(r).galley(
                r.left_center() - vec2(0., text.size().y / 2.),
                text,
                WHITE,
            );
            hit(ui, r, Sense::hover()).on_hover_text(&photo.name);
            ui.painter().text(
                r.left_center() + vec2(len + 12., 0.),
                Align2::LEFT_CENTER,
                resolution,
                font(10., "mono"),
                DIM,
            );
        }
        for i in 0..2 {
            let active = if i == 0 {
                !self.history.past.is_empty()
            } else {
                !self.history.future.is_empty()
            };
            if button(
                ui,
                rect(left + i as f32 * 34., 8., 28., 28.),
                "",
                Some((&self.icons, 2 + i)),
                active,
                none,
            )
            .on_hover_text(if i == 0 { "Undo" } else { "Redo" })
            .clicked()
            {
                self.undo(i == 1)
            }
        }
        line(ui, pos2(left + 72., 15.), pos2(left + 72., 29.));
        if button(
            ui,
            rect(left + 83., 8., 116., 28.),
            "Auto Enhance",
            Some((&self.icons, 4)),
            enabled && self.panels.preview.is_none(),
            none,
        )
        .clicked()
        {
            self.panels.preview = None;
            if let Some(p) = self.photo.as_ref().and_then(|p| p.profile) {
                p.enhance(&mut self.history.current.tone)
            } else {
                self.tell("No visible pixels to enhance.")
            }
        }
        if button(
            ui,
            rect(left + 205., 8., 75., 28.),
            "Revert",
            Some((&self.icons, 5)),
            self.history.current != Edits::default(),
            none,
        )
        .clicked()
        {
            self.panels.preview = None;
            self.history.current = Edits::default();
            self.panels.history_changed();
            self.panels.active = None;
        }
        let output =
            enabled && !self.loading && self.cancel.is_none() && self.panels.preview.is_none();
        if button(
            ui,
            rect(w - 162., 8., 69., 28.),
            "Share",
            Some((&self.icons, 6)),
            output,
            none,
        )
        .clicked()
        {
            self.output(true)
        }
        if button(
            ui,
            rect(w - 87., 8., 75., 28.),
            "Export",
            Some((&self.icons, 7)),
            output,
            BG,
        )
        .clicked()
        {
            self.output(false)
        }
    }
    fn inspector(&mut self, ui: &mut Ui, w: f32, h: f32, size: Size) {
        let x = w - 284.;
        let r = rect(x + 15., 58., 255., 44.);
        ui.painter()
            .rect_stroke(r, 4., (1., LINE), StrokeKind::Inside);
        if let Some(frame) = self.frame() {
            let points: Vec<_> = frame
                .bins
                .iter()
                .enumerate()
                .map(|(i, b)| {
                    pos2(
                        r.left() + (i as f32 + 0.5) * r.width() / 256.,
                        r.bottom() - 43.5 * b,
                    )
                })
                .collect();
            for p in &points {
                ui.painter()
                    .vline(p.x, p.y..=r.bottom(), (1., Color32::from_gray(56)));
            }
            ui.painter()
                .add(Shape::line(points, (1., Color32::from_gray(166))));
        } else {
            ui.painter().text(
                r.center(),
                Align2::CENTER_CENTER,
                "No image",
                font(10., "mono"),
                DIM,
            );
        }
        let mut y = 108.;
        if let Some(photo) = &self.photo
            && !photo.camera.is_empty()
        {
            let text = ui
                .painter()
                .layout(photo.camera.clone(), font(10., "mono"), DIM, 255.);
            let height = text.size().y.min(42.);
            ui.painter()
                .with_clip_rect(rect(r.left(), y, 255., height))
                .galley(pos2(r.left(), y), text, DIM);
            y += height + 6.;
        }
        if self.panels.tool == 0 {
            for (i, label) in ["Tone / FX", "Presets", "Lab"].iter().enumerate() {
                if button(
                    ui,
                    rect(x + 13. + i as f32 * 87.7, y + 6., 83.7, 26.),
                    label,
                    None,
                    self.photo.is_some(),
                    if i == self.panels.tab {
                        ACTIVE
                    } else {
                        Color32::TRANSPARENT
                    },
                )
                .clicked()
                {
                    self.panels.switch(0, i)
                }
            }
            y += 38.;
        }
        line(ui, pos2(x, y), pos2(w, y));
        let mut body = ui.new_child(UiBuilder::new().id_salt("inspector").max_rect(rect(
            x + 1.,
            y + 1.,
            283.,
            h - y - 1.,
        )));
        body.set_clip_rect(body.max_rect());
        ScrollArea::vertical()
            .id_salt((self.panels.tool, self.panels.tab))
            .auto_shrink(false)
            .show(&mut body, |ui| {
                Frame::NONE
                    .inner_margin(Margin::symmetric(14, 0))
                    .show(ui, |ui| {
                        ui.set_width(if self.panels.tool == 0 && self.panels.tab == 0 {
                            251.
                        } else {
                            255.
                        });
                        self.panels.show(
                            ui,
                            &self.icons,
                            self.photo.is_some(),
                            &mut self.history.current,
                            size,
                        );
                    });
            });
    }
    fn workspace(&mut self, ui: &mut Ui) {
        let (w, h) = (ui.max_rect().width(), ui.max_rect().height());
        let size = self.photo.as_ref().map_or([1, 1], |p| p.size());
        let enabled = self.photo.is_some();
        line(ui, pos2(0., 43.5), pos2(w, 43.5));
        line(ui, pos2(43.5, 44.), pos2(43.5, h));
        line(ui, pos2(w - 283.5, 44.), pos2(w - 283.5, h));
        self.top(ui, w, size);
        for (i, label) in ["Adjust   A", "Crop & Transform   C", "Retouch & Local   B"]
            .iter()
            .enumerate()
        {
            if button(
                ui,
                rect(6., 54. + 38. * i as f32, 32., 32.),
                "",
                Some((&self.icons, 8 + i)),
                enabled,
                if enabled && self.panels.tool == i {
                    ACTIVE
                } else {
                    Color32::TRANSPARENT
                },
            )
            .on_hover_text(*label)
            .clicked()
            {
                self.panels.switch(i, self.panels.tab)
            }
        }
        self.inspector(ui, w, h, size);
        let area = rect(44., 44., w - 328., h - 44.);
        let mut viewport = ui.new_child(UiBuilder::new().id_salt("view").max_rect(area));
        viewport.set_clip_rect(area);
        let geo = &self.history.current.geo;
        self.view.geometry_ready = self.rendered.as_ref().map_or_else(
            || geo == &Geometry::default(),
            |(shown, crop)| shown == geo && *crop == (self.panels.tool == 1),
        );
        let tex = self.frame().map(|f| f.texture.clone());
        if self.view.show(
            &mut viewport,
            &self.icons,
            tex.as_ref(),
            size,
            &mut self.history.current,
            &mut self.panels,
        ) {
            self.choose()
        }
        if !self.error
            && self
                .notice
                .as_ref()
                .is_some_and(|(_, time)| time.elapsed() > Duration::from_millis(1800))
        {
            self.notice = None
        }
        let message = if self.importing {
            Some("Importing Electron edits and presets…")
        } else if self.loading {
            Some("Opening image…")
        } else if self.reference {
            Some("Analyzing reference…")
        } else if self.closing {
            Some("Cancelling export…")
        } else if self.cancel.is_some() {
            Some("Exporting…   Esc to cancel")
        } else if self.preparing {
            Some("Preparing palette transfer…")
        } else {
            self.notice.as_ref().map(|n| n.0.as_str())
        };
        if let Some(msg) = message {
            let text = ui
                .painter()
                .layout(msg.into(), font(11., "medium"), WHITE, w - 100.);
            let dismiss = self.error && self.notice.as_ref().is_some_and(|n| n.0 == msg);
            let r = Rect::from_center_size(
                pos2(w / 2., 72.),
                text.size() + vec2(if dismiss { 56. } else { 26. }, 14.),
            );
            let alert = hit(ui, r, Sense::hover());
            alert.widget_info(|| WidgetInfo::labeled(WidgetType::Label, true, msg));
            ui.ctx().accesskit_node_builder(alert.id, |node| {
                node.set_live(if dismiss {
                    accesskit::Live::Assertive
                } else {
                    accesskit::Live::Polite
                });
            });
            ui.painter().rect_filled(r, 14., BG);
            ui.painter()
                .rect_stroke(r, 14., (1., HOVER), StrokeKind::Inside);
            ui.painter().galley(
                r.left_center() + vec2(13., -text.size().y / 2.),
                text,
                WHITE,
            );
            if dismiss {
                let b = ui.put(
                    Rect::from_center_size(r.right_center() - vec2(16., 0.), Vec2::splat(22.)),
                    Button::new("×").frame(false),
                );
                b.widget_info(|| WidgetInfo::labeled(WidgetType::Button, true, "Dismiss error"));
                if b.clicked() {
                    self.notice = None;
                }
            } else {
                ui.ctx().request_repaint_after(Duration::from_millis(200));
            }
        }
    }
}

impl Editor {
    fn dialogs(&mut self) {
        let ctx = self.ctx.clone();
        let entering = !self.modal_open && (self.panels.dialog.is_some() || self.output.is_some());
        if entering {
            self.modal_focus = ctx.memory(|m| m.focused());
            self.dialog_error.clear();
        }
        self.show_dialogs(entering);
        self.modal_open = self.panels.dialog.is_some() || self.output.is_some();
        if !self.modal_open
            && let Some(id) = self.modal_focus.take()
        {
            ctx.memory_mut(|m| m.request_focus(id));
        }
    }
    fn show_dialogs(&mut self, entering: bool) {
        let ctx = self.ctx.clone();
        let modal = |id: &str| {
            Modal::new(Id::new(id))
                .backdrop_color(Color32::from_black_alpha(199))
                .frame(
                    Frame::NONE
                        .inner_margin(16)
                        .corner_radius(8.)
                        .fill(Color32::from_gray(13))
                        .stroke((1., HOVER)),
                )
        };
        if let Some(index) = self.panels.dialog {
            let mut close = false;
            let response = modal("preset-dialog").show(&ctx, |ui| {
                ui.set_width(306.);
                title(ui, OPERATIONS[index]);
                ui.add_space(14.);
                if index < 3 {
                    let field = ui.add_sized(
                        [306., 30.],
                        TextEdit::singleline(&mut self.panels.name)
                            .hint_text("Preset name")
                            .char_limit(48),
                    );
                    if entering {
                        field.request_focus();
                    }
                    ui.ctx()
                        .accesskit_node_builder(field.id, |n| n.set_label("Preset name"));
                } else {
                    ui.label(&self.panels.name);
                }
                if !self.dialog_error.is_empty() {
                    ui.colored_label(Color32::LIGHT_RED, &self.dialog_error);
                }
                ui.add_space(14.);
                let enter = index < 3 && ui.input(|i| i.key_pressed(Key::Enter));
                if let Some(i) =
                    grid(ui, &["Cancel", OPERATIONS[index]], 2, 1).or(enter.then_some(1))
                {
                    if i == 0 {
                        close = true
                    } else {
                        match self
                            .panels
                            .save_preset(&self.dir, &self.history.current, index)
                        {
                            Ok(()) => close = true,
                            Err(e) => self.dialog_error = e.to_string(),
                        }
                    }
                }
            });
            if close || response.should_close() {
                self.panels.dialog = None;
                self.dialog_error.clear()
            }
            return;
        }
        let (Some(mut out), Some(photo)) = (self.output.take(), self.photo.clone()) else {
            return;
        };
        let original = self.history.current.geo.size(photo.size());
        let mut close = false;
        let result = modal("output-dialog").show(&ctx, |ui| {
            self.output_controls(ui, &mut out, photo, original, &mut close)
        });
        if !close && !result.should_close() {
            self.output = Some(out)
        }
    }

    fn output_controls(
        &mut self,
        ui: &mut Ui,
        out: &mut Output,
        photo: Arc<Photo>,
        original: Size,
        close: &mut bool,
    ) {
        ui.set_width(306.);
        ui.label(
            RichText::new(if out.share {
                "Share image"
            } else {
                "Export image"
            })
            .font(font(13., "bold")),
        );
        ui.add_space(14.);
        if out.share {
            ui.colored_label(
                DIM,
                "Use Save as Copy, then share the file from your file manager.",
            );
        } else {
            let r = row(ui, 32.);
            let save = button(
                ui,
                rect(r.left(), r.top(), 67., 28.),
                "Save",
                Some((&self.icons, 34)),
                self.document.is_some(),
                HOVER,
            );
            if !self.modal_open && self.document.is_some() {
                save.request_focus();
            }
            if save.clicked() {
                let Some(doc) = self.document.as_mut() else {
                    self.dialog_error = "Saved edits are protected. Use Save as Copy.".into();
                    return;
                };
                match doc.save(&photo.key, photo.size(), &self.history.current) {
                    Ok(()) => {
                        self.tell("Edits saved on this device");
                        *close = true
                    }
                    Err(e) => self.dialog_error = e.to_string(),
                }
            }
            let text = ui.painter().layout(
                if self.document.is_some() {
                    "Save edits on this device. Reopen the original to continue editing."
                } else {
                    "Saved edits are protected. Use Save as Copy."
                }
                .into(),
                font(11., "regular"),
                DIM,
                225.,
            );
            ui.painter().galley(r.min + vec2(79., 0.), text, DIM);
            end(ui)
        }
        if !self.dialog_error.is_empty() {
            ui.colored_label(Color32::LIGHT_RED, &self.dialog_error);
        }
        ui.add_space(12.);
        let name = files::copy_name(&photo.name, out.format == 1);
        ui.add(Label::new(RichText::new(name).font(font(11., "mono"))).truncate());
        ui.add_space(8.);
        choice(ui, "", &["PNG", "JPEG"], &mut out.format);
        ui.add_space(14.);
        let r = row(ui, 28.);
        ui.painter().text(
            r.left_center(),
            Align2::LEFT_CENTER,
            "Dimensions",
            font(12., "medium"),
            WHITE,
        );
        if button(
            ui,
            rect(r.right() - 155., r.top(), 155., 28.),
            &format!("{} × {} px", original[0], original[1]),
            Some((&self.icons, 5)),
            true,
            Color32::TRANSPARENT,
        )
        .on_hover_text("Reset dimensions")
        .clicked()
        {
            out.fields = original.map(|n| n.to_string())
        }
        let r = row(ui, 54.);
        for i in 0..2 {
            let x = r.left() + i as f32 * 173.;
            ui.painter().text(
                pos2(x, r.top() + 10.),
                Align2::LEFT_CENTER,
                if i == 0 { "Width (px)" } else { "Height (px)" },
                font(11., "regular"),
                DIM,
            );
            let field = ui.put(
                rect(x, r.top() + 21., 133., 30.),
                TextEdit::singleline(&mut out.fields[i])
                    .font(font(12., "mono"))
                    .char_limit(8),
            );
            if !self.modal_open && i == 0 && (out.share || self.document.is_none()) {
                field.request_focus();
            }
            ui.ctx().accesskit_node_builder(field.id, |n| {
                n.set_label(["Width in pixels", "Height in pixels"][i])
            });
            if field.changed() {
                out.link(i, original)
            }
        }
        if button(
            ui,
            rect(r.left() + 139., r.top() + 21., 28., 28.),
            "",
            Some((&self.icons, if out.locked { 35 } else { 36 })),
            true,
            if out.locked { ACTIVE } else { BG },
        )
        .on_hover_text("Lock aspect ratio")
        .clicked()
        {
            out.locked = !out.locked;
            out.link(0, original)
        }
        let target = out.fields.each_ref().map(|s| s.parse::<u32>().unwrap_or(0));
        let valid = files::valid_size(target, original);
        if !valid {
            for (i, &n) in target.iter().enumerate() {
                if n == 0 || n > 16384 || u64::from(target[0]) * u64::from(target[1]) > 64_000_000 {
                    ui.painter().rect_stroke(
                        rect(r.left() + i as f32 * 173., r.top() + 21., 133., 30.),
                        4.,
                        (1., Color32::LIGHT_RED),
                        StrokeKind::Inside,
                    );
                }
            }
            ui.add_space(6.);
            ui.colored_label(
                Color32::LIGHT_RED,
                if target.contains(&0) {
                    "Enter a positive width and height."
                } else {
                    "Use up to 16,384 px per side and 64 MP, or reset the size."
                },
            );
        }
        let jpeg = out.format == 1;
        if jpeg {
            slider(ui, "Quality", &mut out.quality, 1., 100., 92.);
            hint(ui, "JPEG flattens transparency onto a white background.")
        }
        if self.panels.tool == 2 && self.history.current.lab.displaces() {
            hint(
                ui,
                "The copy includes Lab effects hidden during retouching.",
            )
        }
        end(ui);
        ui.add_space(14.);
        let r = row(ui, 28.);
        if button(
            ui,
            rect(r.right() - 208., r.top(), 72., 28.),
            "Cancel",
            None,
            true,
            Color32::TRANSPARENT,
        )
        .clicked()
        {
            *close = true
        }
        if button(
            ui,
            rect(r.right() - 130., r.top(), 130., 28.),
            "Save as Copy",
            Some((&self.icons, 7)),
            valid,
            if valid { WHITE } else { BG },
        )
        .clicked()
        {
            let ext: &[&str] = if jpeg { &["jpg", "jpeg"] } else { &["png"] };
            if let Some(mut path) = rfd::FileDialog::new()
                .set_file_name(files::copy_name(&photo.name, jpeg))
                .add_filter(if jpeg { "JPEG" } else { "PNG" }, ext)
                .save_file()
            {
                if path.extension().is_none() {
                    path.set_extension(ext[0]);
                    if path.exists() {
                        self.dialog_error =
                            "Pick the existing file with its extension to confirm replacement."
                                .into();
                        return;
                    }
                }
                let destination = match files::Destination::capture(path) {
                    Ok(d) => d,
                    Err(e) => {
                        self.dialog_error = e.to_string();
                        return;
                    }
                };
                let cancel = Arc::new(AtomicBool::new(false));
                self.cancel = Some(cancel.clone());
                let edit = self.history.current.clone();
                let quality = out.quality as u8;
                self.run(Job::Export, move || {
                    Event::Exported(files::export(
                        &photo,
                        &edit,
                        destination,
                        target,
                        jpeg,
                        quality,
                        &cancel,
                    ))
                });
                *close = true;
            }
        }
    }
    fn menu(&mut self) {
        if !self.menu {
            return;
        }
        let ctx = self.ctx.clone();
        let mut action = None;
        let mut focus_menu=ctx.input(|i|i.events.iter().any(|e|matches!(e,eframe::egui::Event::Key{key:Key::F|Key::E|Key::V,modifiers,pressed:true,..} if modifiers.alt)));
        if let Some(n) = self.menu_tab
            && let Some(delta) = ctx.input(|i| {
                if i.key_pressed(Key::ArrowLeft) {
                    Some(2)
                } else if i.key_pressed(Key::ArrowRight) {
                    Some(1)
                } else {
                    None
                }
            })
        {
            self.menu_tab = Some((n + delta) % 3);
            focus_menu = true;
        }
        let bar = Area::new(Id::new("menu"))
            .fixed_pos([0., 0.])
            .order(Order::Foreground)
            .show(&ctx, |ui| {
                Frame::popup(ui.style()).show(ui, |ui| {
                    ui.horizontal(|ui| {
                        for (n, title) in ["File", "Edit", "View"].iter().enumerate() {
                            let res = ui.selectable_label(self.menu_tab == Some(n), *title);
                            if res.clicked() {
                                self.menu_tab = if self.menu_tab == Some(n) {
                                    None
                                } else {
                                    Some(n)
                                };
                            }
                        }
                    });
                    if let Some(tab) = self.menu_tab {
                        ui.separator();
                        let items: &[&str] = match tab {
                            0 => &[
                                "Open Image…     Ctrl+O",
                                "Export…             Ctrl+E",
                                "Share…    Ctrl+Shift+S",
                                "Import Electron profile…",
                                "Quit",
                            ],
                            1 => &["Paste image", "Undo     Ctrl+Z", "Redo     Ctrl+Shift+Z"],
                            _ => &["Toggle Full Screen     F11", "Minimize"],
                        };
                        for (i, &name) in items.iter().enumerate() {
                            let enabled = match (tab, i) {
                                (0, 1 | 2) => {
                                    self.photo.is_some()
                                        && self.panels.preview.is_none()
                                        && self.cancel.is_none()
                                }
                                (1, 1) => !self.history.past.is_empty(),
                                (1, 2) => !self.history.future.is_empty(),
                                _ => true,
                            };
                            #[cfg(target_os = "macos")]
                            let name = name.replace("Ctrl+Shift+", "⇧⌘").replace("Ctrl+", "⌘");
                            let item = ui.add_enabled(enabled, Button::new(name).frame(false));
                            if enabled && focus_menu {
                                item.request_focus();
                                focus_menu = false;
                            }
                            if item.clicked() {
                                action = Some((tab, i));
                            }
                        }
                    }
                });
            });
        if action.is_some() || bar.response.clicked_elsewhere() {
            self.menu = false;
            self.menu_tab = None;
        }
        match action {
            Some((0, 0)) => self.choose(),
            Some((0, 1)) => self.output(false),
            Some((0, 2)) => self.output(true),
            Some((0, 3)) => self.import_profile(),
            Some((0, 4)) => ctx.send_viewport_cmd(ViewportCommand::Close),
            Some((1, 0)) => self.open(Input::Clipboard),
            Some((1, i)) => self.undo(i == 2),
            Some((2, 0)) => ctx.send_viewport_cmd(ViewportCommand::Fullscreen(
                !ctx.input(|i| i.viewport().fullscreen.unwrap_or(false)),
            )),
            Some((2, 1)) => ctx.send_viewport_cmd(ViewportCommand::Minimized(true)),
            _ => {}
        }
    }
}
impl eframe::App for Editor {
    #[cfg(target_os = "macos")]
    fn raw_input_hook(&mut self, ctx: &Context, input: &mut RawInput) {
        for action in crate::macos::pending() {
            match action {
                crate::macos::Action::Open(path) => {
                    self.open(Input::File(path));
                    ctx.send_viewport_cmd(ViewportCommand::Minimized(false));
                    ctx.send_viewport_cmd(ViewportCommand::Focus);
                }
                crate::macos::Action::Command('v')
                    if !ctx
                        .memory(|m| m.focused())
                        .is_some_and(|id| TextEdit::load_state(ctx, id).is_some()) =>
                {
                    if !self.modal_open && !self.importing {
                        self.open(Input::Clipboard);
                    }
                }
                crate::macos::Action::Command(key) => crate::macos::command(key, input),
            }
        }
    }

    fn update(&mut self, ctx: &Context, _: &mut eframe::Frame) {
        ctx.accesskit_node_builder(accesskit_root_id(), |node| node.set_label("Interference"));
        let pointer = ctx.input(|i| i.pointer.any_pressed());
        let keyboard = ctx.input(|i| {
            i.events
                .iter()
                .any(|e| matches!(e, eframe::egui::Event::Key { pressed: true, .. }))
        });
        if pointer || keyboard {
            ctx.data_mut(|d| d.insert_temp(Id::new("keyboard-focus"), !pointer))
        }
        self.accept();
        if self.closing && self.cancel.is_none() {
            ctx.send_viewport_cmd(ViewportCommand::Close);
            return;
        }
        if ctx.input(|i| i.viewport().close_requested())
            && let Some(cancel) = &self.cancel
        {
            ctx.send_viewport_cmd(ViewportCommand::CancelClose);
            self.closing = true;
            cancel.store(true, Ordering::Release);
        }
        if self.closing {
            return;
        }
        if !ctx.input(|i| i.pointer.primary_down() || i.pointer.primary_released()) {
            ctx.data_mut(|d| d.remove::<bool>(Id::new("cancel-drag")));
        }
        if self.importing && ctx.input(|i| i.viewport().close_requested()) {
            ctx.send_viewport_cmd(ViewportCommand::CancelClose);
        }
        if self.output.is_some() || self.panels.dialog.is_some() {
            self.menu = false;
            self.menu_tab = None;
        }
        self.shortcuts();
        let previous = self.history.current.clone();
        let old_past = self.history.past.len();
        CentralPanel::default()
            .frame(Frame::NONE.fill(BLACK))
            .show(ctx, |ui| {
                if self.importing {
                    ui.disable();
                }
                self.workspace(ui)
            });
        if previous != self.history.current
            && self.history.start.is_none()
            && old_past == self.history.past.len()
        {
            self.history.start = Some(previous)
        }
        let gesture = ctx.input(|i| {
            i.focused
                && (i.pointer.primary_down()
                    || [
                        Key::ArrowUp,
                        Key::ArrowDown,
                        Key::ArrowLeft,
                        Key::ArrowRight,
                        Key::PageDown,
                        Key::PageUp,
                        Key::Home,
                        Key::End,
                    ]
                    .iter()
                    .any(|k| i.key_down(*k)))
        });
        if !gesture {
            self.history.commit()
        }
        self.menu();
        self.dialogs();
        self.schedule();
    }
}
