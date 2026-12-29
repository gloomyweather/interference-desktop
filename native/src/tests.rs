use crate::{model::*, render::*};
use image::{Rgba, RgbaImage};
use sha2::{Digest, Sha256};
fn fixture() -> RgbaImage {
    RgbaImage::from_fn(137, 83, |x, y| {
        Rgba([
            (x * 17 + y * 3) as u8,
            (x + 7 * y) as u8,
            (x * 9 + y * 21) as u8,
            if x % 13 == 0 {
                0
            } else if y % 7 == 0 {
                115
            } else {
                255
            },
        ])
    })
}
#[test]
fn matches_editor_pixels() {
    let hashes: std::collections::BTreeMap<String, String> =
        serde_json::from_str(include_str!("../tests/reference.json")).unwrap();
    let img = fixture();
    let mut failed = vec![];
    for (name, hash) in &hashes {
        let mut e = Edits::default();
        let l = &mut e.lab;
        l.cell = Some(16.);
        l.persistence = 39.;
        l.character = ["off", "ascii", "braille", "blocks", "ansi"]
            .iter()
            .position(|v| v == name)
            .unwrap_or(0);
        l.display = [
            "off",
            "macintosh",
            "gameBoy",
            "cga",
            "ega",
            "teletext",
            "crt",
            "eInk",
        ]
        .iter()
        .position(|v| v == name)
        .unwrap_or(0);
        for (method, m) in ["bayer", "floydSteinberg", "atkinson", "blueNoise"]
            .iter()
            .enumerate()
        {
            for (palette, p) in ["grayscale4", "monochrome", "gameBoy", "retro16"]
                .iter()
                .enumerate()
            {
                if *name == format!("{m}{p}") {
                    e.tone.dither = Dither {
                        enabled: true,
                        method,
                        palette,
                        size: 3.,
                        intensity: 76.,
                    }
                }
            }
        }
        match name.as_str() {
            "brush" | "multi" | "selective" | "healing" | "redEye" => {
                let tool = match name.as_str() {
                    "selective" => 1,
                    "healing" => 2,
                    "redEye" => 3,
                    _ => 0,
                };
                let mut m = Mask {
                    tool,
                    points: vec![[24., 12.], [58., 36.], [92., 52.]],
                    diameter: 19.,
                    feather: 57.,
                    ..Default::default()
                };
                if tool % 2 == 1 {
                    m.points = vec![[24., 12.], [80., 62.]]
                }
                match tool {
                    0 => m.exposure = 1.15,
                    1 => {
                        m.exposure = -0.35;
                        m.saturation = 34.;
                        m.blur = 44.
                    }
                    2 => m.donor = Some([45., 18.]),
                    _ => m.strength = 88.,
                }
                if name == "multi" {
                    m.strokes.push(Arc::new(BrushStroke {
                        points: vec![[54., 34.]],
                        diameter: 31.,
                        feather: 15.,
                    }))
                }
                e.masks.push(Arc::new(m))
            }
            "algorithm" => {
                l.sorting = true;
                l.key = 1;
                l.threshold = 21.;
                l.quantization = 1;
                l.mosh = true;
                l.permutation = true
            }
            "tone" => {
                e.tone = Tone {
                    exposure: 0.72,
                    brilliance: 24.,
                    saturation: -17.,
                    contrast: 33.,
                    warmth: 40.,
                    highlights: 12.,
                    vibrance: 40.,
                    tint: -6.,
                    shadows: -32.,
                    whites: 9.,
                    blacks: 2.,
                    ..Default::default()
                }
            }
            "projection" => {
                e.geo = Geometry {
                    turns: 1,
                    straighten: 12.5,
                    horizontal: 15.,
                    vertical: -18.,
                    ..Default::default()
                }
            }
            _ => {
                if !e.tone.dither.enabled {
                    e.tone = serde_json::from_value(serde_json::json!({(name):69})).unwrap()
                }
            }
        }
        let out = render(&img, &e, size(&img), false);
        if format!("{:x}", Sha256::digest(out.as_raw())) != *hash {
            failed.push(name)
        }
    }
    assert!(
        failed.is_empty(),
        "{}/{} mismatches: {:?}",
        failed.len(),
        hashes.len(),
        failed
    )
}

use crate::{
    files::{self, Input},
    tone::Profile,
};
use std::sync::{Arc, atomic::AtomicBool};
#[test]
fn copies_restore_and_cancel() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let src = dir.path().join("Тест 1.png");
    let img = fixture();
    img.save(&src)?;
    let photo = files::open(Input::File(src.clone()), dir.path())?;
    assert_eq!(*photo.image, img);
    let mut e = Edits::default();
    photo.profile.unwrap().enhance(&mut e.tone);
    e.tone.grain = 33.;
    e.tone.bloom = 15.;
    e.geo.select(photo.size(), 2);
    e.geo.transform(photo.size(), 0);
    e.masks.push(Arc::new(Mask {
        points: vec![[30., 20.], [40., 33.]],
        exposure: 1.,
        ..Default::default()
    }));
    e.lab.display = 2;
    files::save_json(&photo.key, &e)?;
    assert_eq!(
        files::open(Input::File(src.clone()), dir.path())?
            .restore()?
            .0,
        e
    );
    let path = dir.path().join(files::copy_name(&photo.name, false));
    let size = e.geo.size(photo.size());
    let preview = render(&photo.image, &e, photo.size(), false);
    let cancel = AtomicBool::new(false);
    files::export(
        &photo,
        &e,
        files::Destination::capture(path.clone())?,
        size,
        false,
        92,
        &cancel,
    )?;
    assert_eq!(image::open(&path)?.into_rgba8(), preview);
    assert!(
        files::export(
            &photo,
            &e,
            files::Destination::capture(src.clone())?,
            size,
            false,
            92,
            &cancel
        )
        .is_err()
    );
    assert_eq!(image::open(&src)?.into_rgba8(), img);
    assert!(
        files::export(
            &photo,
            &Edits::default(),
            files::Destination::capture(path.clone())?,
            photo.size(),
            false,
            92,
            &AtomicBool::new(true)
        )
        .is_err()
    );
    assert_eq!(image::open(&path)?.into_rgba8(), preview);
    let jpeg = dir.path().join("test.jpg");
    files::export(
        &photo,
        &e,
        files::Destination::capture(jpeg.clone())?,
        [39, 27],
        true,
        92,
        &cancel,
    )?;
    assert_eq!(image::open(&jpeg)?.into_rgb8().dimensions(), (39, 27));
    assert!(!files::valid_size([0, 5], photo.size()));
    assert!(!files::valid_size([9000, 9000], photo.size()));
    assert!(files::valid_size([20000, 20], [20000, 20]));
    std::fs::write(&photo.key, b"broken")?;
    assert!(photo.restore().is_err());
    std::fs::write(&path, b"broken")?;
    assert!(files::open(Input::File(path), dir.path()).is_err());
    Ok(())
}
#[test]
fn transforms_and_history() {
    let mut history = History::default();
    history.start = Some(history.current.clone());
    let g = &mut history.current.geo;
    g.select([137, 83], 3);
    let start = g.clone();
    for _ in 0..4 {
        g.transform([137, 83], 0)
    }
    assert_eq!(*g, start);
    for axis in [1, 2] {
        g.transform([137, 83], axis);
        g.transform([137, 83], axis);
        assert_eq!(*g, start)
    }
    history.commit();
    history.step(false);
    assert_eq!(history.current, Edits::default());
    history.step(true);
    assert_eq!(history.current.geo, start);
    history.start = Some(history.current.clone());
    history.current.tone.exposure = 2.;
    history.cancel();
    assert_eq!(history.current.tone.exposure, 0.);
}
#[test]
fn profiles_and_presets() {
    let profile = Profile::analyze(&fixture()).unwrap();
    let p = profile.recipe();
    let t = Tone::default();
    assert_eq!(t.blend(&p, 0.), t);
    assert_eq!(t.blend(&p, 100.), p);
    assert!(Profile::analyze(&RgbaImage::new(1, 1)).is_none());
    assert_eq!(profile.transfer(profile), [1., 1., 0., 0., 0.]);
    let built: Vec<Preset> = serde_json::from_str(include_str!("../assets/presets.json")).unwrap();
    assert_eq!(built.len(), 12);
    for preset in built {
        assert_ne!(preset.values, t)
    }
}
#[test]
fn transparent_jpeg_and_invalid_output() -> anyhow::Result<()> {
    let dir = tempfile::tempdir()?;
    let source = dir.path().join("source.png");
    RgbaImage::new(17, 10).save(&source)?;
    let photo = files::open(Input::File(source), dir.path())?;
    let dest = dir.path().join("copy.jpeg");
    let cancel = AtomicBool::new(false);
    files::export(
        &photo,
        &Edits::default(),
        files::Destination::capture(dest.clone())?,
        [17, 10],
        true,
        92,
        &cancel,
    )?;
    assert!(
        image::open(&dest)?
            .into_rgb8()
            .pixels()
            .all(|p| p.0 == [255; 3])
    );
    assert!(
        files::export(
            &photo,
            &Edits::default(),
            files::Destination::capture(dest.clone())?,
            [1, 1],
            false,
            92,
            &cancel
        )
        .is_err()
    );
    Ok(())
}
#[test]
#[ignore = "manual performance run"]
fn timings() {
    let img = RgbaImage::from_fn(3200, 1600, |x, y| {
        Rgba([(x / 13) as u8, (y / 7) as u8, ((x + y) / 20) as u8, 255])
    });
    let mut e = Edits::default();
    for mode in ["tone", "bloom", "ascii", "gameboy"] {
        e.tone.bloom = if mode == "bloom" { 40. } else { 0. };
        e.lab.character = usize::from(mode == "ascii");
        e.lab.display = if mode == "gameboy" { 2 } else { 0 };
        let mut times = vec![];
        for i in 0..13 {
            e.tone.exposure = i as f64 / 10.;
            let start = std::time::Instant::now();
            let out = render(&img, &e, size(&img), false);
            std::hint::black_box(histogram(&out));
            if i > 0 {
                times.push(start.elapsed().as_secs_f64() * 1000.)
            }
        }
        times.sort_by(f64::total_cmp);
        println!(
            "{mode} median {:0.1}, p95 {:0.1} ms",
            (times[5] + times[6]) / 2.,
            times[11]
        );
    }
}

#[test]
fn recover_presets_without_losing_the_original() -> anyhow::Result<()> {
    use crate::panels::Panels;
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("presets.json");
    let raw = br#"[{"name":"Sun","values":{"exposure":1}},{"name":"Sun","values":{}},null,{"name":"Damaged","values":{"grain":900}}]"#;
    std::fs::write(&path, raw)?;
    let mut panel = Panels::load(dir.path());
    assert!(panel.broken);
    assert_eq!(panel.library.len(), 1);
    panel.name = "New".into();
    assert!(panel.save_preset(dir.path(), &Edits::default(), 0).is_err());
    std::fs::write(&path, b"unknown")?;
    assert!(panel.recover_presets(dir.path()).is_err());
    assert!(
        Panels::load(dir.path())
            .recover_presets(dir.path())
            .is_err()
    );
    std::fs::write(&path, raw)?;
    panel.recover_presets(dir.path())?;
    assert!(!panel.broken);
    assert!(dir.path().read_dir()?.flatten().any(|entry| {
        entry
            .file_name()
            .to_string_lossy()
            .starts_with("presets-backup-")
            && std::fs::read(entry.path()).unwrap() == raw
    }));
    panel.save_preset(dir.path(), &Edits::default(), 0)?;
    let loaded = Panels::load(dir.path());
    assert_eq!(loaded.library.len(), 2);
    assert_eq!(loaded.library[0].values.exposure, 1.);
    Ok(())
}

#[test]
#[ignore = "manual performance run"]
fn preview_resize_timings() {
    for transparent in [false, true] {
        let input = RgbaImage::from_fn(3200, 1600, |x, y| {
            Rgba([
                x as u8,
                y as u8,
                17,
                if transparent && x < 128 { x as u8 } else { 255 },
            ])
        });
        let mut times = Vec::new();
        for i in 0..7 {
            let start = std::time::Instant::now();
            let out = resize(&input, [2560, 1280]);
            std::hint::black_box(out);
            if i > 0 {
                times.push(start.elapsed().as_secs_f64() * 1000.);
            }
        }
        times.sort_by(f64::total_cmp);
        println!(
            "Alpha {transparent} resize median {:.1} ms",
            (times[2] + times[3]) / 2.
        );
    }
}

#[test]
fn resize_preserves_alpha_and_handles_opposite_scales() {
    let edge = RgbaImage::from_fn(2, 1, |x, _| {
        if x == 0 {
            Rgba([255, 0, 0, 0])
        } else {
            Rgba([0, 0, 255, 255])
        }
    });
    let pixel = resize(&edge, [1, 1])[(0, 0)];
    assert_eq!(&pixel.0[..3], &[0, 0, 255]);
    assert!(pixel[3].abs_diff(128) <= 1);
    let color = Rgba([42, 70, 199, 255]);
    let wide = RgbaImage::from_pixel(32767, 1, color);
    let tall = resize(&wide, [1, 16384]);
    assert!(tall.pixels().all(|p| *p == color));
    assert_eq!(size(&tall), [1, 16384]);
}

#[test]
fn preview_levels_and_crop_edges() -> anyhow::Result<()> {
    assert_eq!(
        scaled_crop([999, 499, 1, 1], [1000, 500], [57, 29]),
        [56, 28, 1, 1]
    );
    assert_eq!(scaled_crop([1, 0, 2, 2], [5, 2], [3, 1]), [1, 0, 1, 1]);
    let dir = tempfile::tempdir()?;
    let path = dir.path().join("wide.png");
    RgbaImage::from_pixel(3200, 1600, Rgba([80, 90, 100, 255])).save(&path)?;
    let photo = files::open(Input::File(path), dir.path())?;
    let mut edits = Edits::default();
    edits.tone.exposure = 0.1;
    assert_eq!(size(photo.live_source(&edits)), [2560, 1280]);
    edits.tone.bloom = 10.;
    assert_eq!(size(photo.live_source(&edits)), [1280, 640]);
    assert_eq!(photo.size(), [3200, 1600]);
    Ok(())
}

#[test]
fn guarded_document_and_destination() -> anyhow::Result<()> {
    use crate::files::{self, Destination, Input};
    use std::{fs, sync::atomic::AtomicBool};
    let temp = tempfile::tempdir()?;
    let src = temp.path().join("source.png");
    fixture().save(&src)?;
    let photo = files::open(Input::File(src), temp.path())?;
    let path = &photo.key;
    let (mut edit, mut doc) = photo.restore()?;
    fs::write(path, br#"{"version":99,"futureDocument":true}"#)?;
    assert!(photo.restore().is_err());
    assert!(doc.save(path, photo.size(), &edit).is_err());
    assert_eq!(fs::read(path)?, br#"{"version":99,"futureDocument":true}"#);
    files::save_json(path, &edit)?;
    let original = fs::read(path)?;
    let (_, mut doc) = photo.restore()?;
    edit.tone.exposure = 1.;
    doc.save(path, photo.size(), &edit)?;
    assert_eq!(fs::read(path.with_extension("json.bak"))?, original);
    assert_eq!(photo.restore()?.0, edit);
    let (_, mut other) = photo.restore()?;
    doc.save(path, photo.size(), &edit)?;
    assert!(other.save(path, photo.size(), &edit).is_err());
    let dest = temp.path().join("new.png");
    let file = Destination::capture(dest.clone())?;
    fs::write(&dest, b"another writer")?;
    assert!(
        files::export(
            &photo,
            &edit,
            file,
            photo.size(),
            false,
            92,
            &AtomicBool::new(false)
        )
        .is_err()
    );
    assert_eq!(fs::read(&dest)?, b"another writer");
    assert!(files::read_optional(&dest, 3).is_err());
    Ok(())
}
#[test]
fn undo_during_gesture_preserves_both_stacks() {
    let mut h = History::default();
    h.start = Some(h.current.clone());
    h.current.tone.exposure = 1.;
    h.commit();
    h.start = Some(h.current.clone());
    h.current.tone.brilliance = 64.;
    h.step(false);
    h.commit();
    assert_eq!(h.current.tone.exposure, 1.);
    assert_eq!(h.current.tone.brilliance, 0.);
    assert_eq!(h.past.len(), 1);
    assert!(h.future.is_empty());
    h.step(false);
    h.start = Some(h.current.clone());
    h.current.tone.blur = 4.;
    h.step(true);
    assert_eq!(h.current, Edits::default());
    assert_eq!(h.future.len(), 1);
}
#[test]
fn icc_preview_matches_decoded_copy() -> anyhow::Result<()> {
    use crate::files::{self, Destination, Input};
    use image::{
        ImageDecoder, ImageEncoder, ImageReader,
        codecs::{jpeg::JpegEncoder, png::PngEncoder},
    };
    use std::sync::atomic::AtomicBool;
    let tmp = tempfile::tempdir()?;
    for jpeg in [false, true] {
        let src = tmp
            .path()
            .join(if jpeg { "input.jpg" } else { "input.png" });
        let f = std::fs::File::create(&src)?;
        let profile = moxcms::ColorProfile::new_adobe_rgb().encode()?;
        if jpeg {
            let mut enc = JpegEncoder::new_with_quality(f, 100);
            enc.set_icc_profile(profile)?;
            enc.write_image(
                &[144, 64, 192].repeat(256),
                16,
                16,
                image::ExtendedColorType::Rgb8,
            )?;
        } else {
            let mut enc = PngEncoder::new(f);
            enc.set_icc_profile(profile)?;
            enc.write_image(
                &[144, 64, 192, 115].repeat(256),
                16,
                16,
                image::ExtendedColorType::Rgba8,
            )?;
        }
        let photo = files::open(Input::File(src), tmp.path())?;
        let pixel = photo.preview[(0, 0)];
        for (c, target) in [165, 61, 196].into_iter().enumerate() {
            assert!(pixel[c].abs_diff(target) <= 4, "{pixel:?}");
        }
        assert_eq!(pixel[3], if jpeg { 255 } else { 115 });
        let dest = tmp.path().join(if jpeg { "copy.jpg" } else { "copy.png" });
        files::export(
            &photo,
            &Edits::default(),
            Destination::capture(dest.clone())?,
            photo.size(),
            jpeg,
            100,
            &AtomicBool::new(false),
        )?;
        let mut decoder = ImageReader::open(&dest)?.into_decoder()?;
        let icc = decoder.icc_profile()?.expect("embedded output profile");
        assert_eq!(
            moxcms::ColorProfile::new_from_slice(&icc)?.color_space,
            moxcms::DataColorSpace::Rgb
        );
        let copy = image::open(&dest)?.into_rgba8();
        if !jpeg {
            assert_eq!(copy, *photo.preview);
        }
        for i in 0..4 {
            assert!(copy[(0, 0)][i].abs_diff(pixel[i]) <= 2);
        }
    }
    Ok(())
}
#[test]
fn opening_requests_are_consumed_once() -> anyhow::Result<()> {
    use crate::files;
    let tmp = tempfile::tempdir()?;
    let file = tmp.path().join("two images.png");
    files::activate(tmp.path(), Some(file.clone()))?;
    assert_eq!(files::requests(tmp.path())?, vec![Some(file)]);
    assert!(files::requests(tmp.path())?.is_empty());
    Ok(())
}
#[test]
#[ignore = "uses a synthetic Electron profile provided by the test harness"]
fn migrate_electron() -> anyhow::Result<()> {
    let source = std::path::PathBuf::from(
        std::env::var_os("INTERFERENCE_TEST_PROFILE").expect("synthetic 0.1 profile"),
    );
    let tmp = tempfile::tempdir()?;
    let status = crate::legacy::import(&source, tmp.path())?;
    assert!(
        status.starts_with("Imported 1 documents and 1 presets"),
        "{status}"
    );
    let presets = crate::panels::Panels::load(tmp.path());
    assert_eq!(presets.library[0].name, "MigrationTest");
    let photo = crate::files::open(
        crate::files::Input::File(source.parent().unwrap().join("input.png")),
        tmp.path(),
    )?;
    let (edits, _) = photo.restore()?;
    assert_eq!(edits.tone.exposure, 1.02);
    assert_eq!(edits.tone, presets.library[0].values);
    let status = crate::legacy::import(&source, tmp.path())?;
    assert!(status.contains("Skipped 2 existing"), "{status}");
    Ok(())
}

#[cfg(target_os = "macos")]
#[test]
fn running_editor_receives_activation() -> anyhow::Result<()> {
    let profile = tempfile::tempdir()?;
    let (send, receive) = std::sync::mpsc::channel();
    let _watcher = files::watch_requests(profile.path(), move || {
        let _ = send.send(());
    })?;
    let file = profile.path().join("Фото 1.jpeg");
    files::activate(profile.path(), Some(file.clone()))?;
    receive.recv_timeout(std::time::Duration::from_secs(5))?;
    assert_eq!(files::requests(profile.path())?, vec![Some(file)]);
    Ok(())
}

#[cfg(target_os = "macos")]
#[test]
#[ignore = "copy the synthetic sample one.png in Finder first"]
fn finder_paste_opens_the_file() -> anyhow::Result<()> {
    let source =
        std::path::PathBuf::from(std::env::var("INTERFERENCE_PAIRS")?).join("sample one.png");
    anyhow::ensure!(
        arboard::Clipboard::new()?.get().file_list()? == std::slice::from_ref(&source),
        "Copy the synthetic sample one.png in Finder first"
    );
    let dir = tempfile::tempdir()?;
    let pasted = files::open(Input::Clipboard, dir.path())?;
    let from_disk = files::open(Input::File(source), dir.path())?;
    assert_eq!(pasted.size(), [816, 544]);
    assert_eq!(pasted.key, from_disk.key);
    assert_eq!(pasted.image, from_disk.image);
    let mut edits = Edits::default();
    edits.tone.exposure = 1.;
    let preview = render(&pasted.preview, &edits, pasted.size(), false);
    assert_eq!(
        format!("{:x}", Sha256::digest(preview.as_raw())),
        "8285b18f878605405b4bfd62960bfe22073e74b9a7793a9ea6045549eaea4bb7"
    );
    Ok(())
}
