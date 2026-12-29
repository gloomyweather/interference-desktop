#![cfg_attr(all(target_os = "windows", not(test)), windows_subsystem = "windows")]
mod app;
mod detail;
mod display;
mod files;
mod lab;
mod legacy;
#[cfg(target_os = "macos")]
mod macos;
mod model;
mod panels;
mod render;
#[cfg(test)]
mod tests;
mod tone;
mod viewport;
mod widgets;
fn main() -> std::process::ExitCode {
    if let Err(error) = launch() {
        eprintln!("Interference: {error}");
        rfd::MessageDialog::new()
            .set_title("Interference")
            .set_level(rfd::MessageLevel::Error)
            .set_description("Could not start the editor. Check your graphics driver and whether the local profile can be opened.")
            .show();
        return std::process::ExitCode::FAILURE;
    }
    std::process::ExitCode::SUCCESS
}
fn launch() -> anyhow::Result<()> {
    use eframe::egui;
    let dir = files::profile_dir()?;
    let lock = std::fs::OpenOptions::new()
        .create(true)
        .truncate(false)
        .read(true)
        .write(true)
        .open(dir.join("app.lock"))?;
    if let Err(err) = fs2::FileExt::try_lock_exclusive(&lock) {
        if err.raw_os_error() != fs2::lock_contended_error().raw_os_error() {
            return Err(err.into());
        }
        files::activate(&dir, std::env::args_os().nth(1).map(Into::into))?;
        return Ok(());
    }
    files::log(&dir, "start");
    let profile = dir.clone();
    let image = image::load_from_memory(include_bytes!("../assets/icon.png"))?.into_rgba8();
    let icon = egui::IconData {
        width: image.width(),
        height: image.height(),
        rgba: image.into_raw(),
    };
    let options = eframe::NativeOptions {
        // The editor already applies its own dither, keep exact preview bytes.
        dithering: false,
        persistence_path: Some(dir.join("window.ron")),
        viewport: egui::ViewportBuilder::default()
            .with_title("Interference")
            .with_app_id("interference")
            .with_icon(icon)
            .with_inner_size([1400., 900.])
            .with_min_inner_size([800., 520.])
            .with_drag_and_drop(true),
        ..Default::default()
    };
    #[cfg(target_os = "macos")]
    macos::prepare();
    let result = eframe::run_native(
        "Interference",
        options,
        Box::new(move |cc| Ok(Box::new(app::Editor::new(&cc.egui_ctx, dir)))),
    )
    .map_err(|e| anyhow::anyhow!("{e}"));
    files::log(
        &profile,
        if result.is_ok() {
            "exit"
        } else {
            "startup_failed"
        },
    );
    result
}
