use crate::{model::*, render::*, tone::Profile};
use anyhow::{Context, Result, ensure};
use image::{
    DynamicImage, ExtendedColorType, ImageDecoder, ImageEncoder, ImageFormat, ImageReader,
    RgbaImage,
    codecs::{jpeg::JpegEncoder, png::PngEncoder},
};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{BufWriter, Cursor, Read, Write},
    path::{Path, PathBuf},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
};

// Diagnostics use fixed event identifiers only. Never persist filenames, EXIF,
// user input, raw errors or image content.
pub fn log(dir: &Path, event: &'static str) {
    use std::time::{SystemTime, UNIX_EPOCH};
    let path = dir.join("events.log");
    if path.metadata().is_ok_and(|m| m.len() > 128 * 1024) {
        let _ = fs::rename(&path, dir.join("events.previous.log"));
    }
    if let Ok(mut log) = fs::OpenOptions::new().create(true).append(true).open(path) {
        let stamp = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs();
        let _ = writeln!(log, "{stamp} {} {event}", env!("CARGO_PKG_VERSION"));
    }
}
pub fn profile_dir() -> Result<PathBuf> {
    if let Some(path) = std::env::var_os("INTERFERENCE_PROFILE_DIR") {
        let path = PathBuf::from(path);
        ensure!(path.is_absolute(), "Profile path must be absolute");
        fs::create_dir_all(&path)?;
        return Ok(path);
    }
    let root = directories::ProjectDirs::from("", "Interference", "InterferenceNative")
        .context("No local profile")?
        .data_local_dir()
        .to_owned();
    fs::create_dir_all(&root)?;
    Ok(root)
}
pub fn atomic_write(path: &Path, write: impl FnOnce(&mut fs::File) -> Result<()>) -> Result<()> {
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().context("Missing folder")?)?;
    write(temp.as_file_mut())?;
    temp.as_file().sync_all()?;
    temp.persist(path)?;
    Ok(())
}
pub fn save_json<T: serde::Serialize>(path: &Path, value: &T) -> Result<()> {
    atomic_write(path, |f| {
        serde_json::to_writer(f, value)?;
        Ok(())
    })
}
pub fn pick() -> Option<PathBuf> {
    rfd::FileDialog::new()
        .add_filter("Images", &["png", "jpg", "jpeg"])
        .pick_file()
}
pub struct Photo {
    pub image: Arc<RgbaImage>,
    pub preview: Arc<RgbaImage>,
    draft: std::sync::OnceLock<RgbaImage>,
    pub name: String,
    pub camera: String,
    pub key: PathBuf,
    pub path: Option<PathBuf>,
    pub profile: Option<Profile>,
}
pub enum Input {
    File(PathBuf),
    Clipboard,
}
pub fn check_size([w, h]: Size) -> Result<()> {
    ensure!(
        w > 0 && h > 0 && w <= 32767 && h <= 32767 && w * h <= 100_000_000,
        "Image too large. Choose up to 100 MP, 32,767 px per side and 256 MiB."
    );
    Ok(())
}
// IEC sRGB profile generated once with Little CMS cmsCreate_sRGBProfile.
// Embed the same D50 PCS and aligned tag table in both encoders.
const SRGB: &[u8] = include_bytes!("../assets/srgb.icc");
fn decode(bytes: &[u8]) -> Result<RgbaImage> {
    let reader = ImageReader::new(Cursor::new(bytes)).with_guessed_format()?;
    ensure!(
        matches!(reader.format(), Some(ImageFormat::Png | ImageFormat::Jpeg)),
        "Unsupported file. Choose a JPEG or PNG image."
    );
    let mut decoder = reader.into_decoder()?;
    check_size(decoder.dimensions().into())?;
    let orientation = decoder.orientation()?;
    let profile = decoder.icc_profile()?;
    let mut image = DynamicImage::from_decoder(decoder)?;
    image.apply_orientation(orientation);
    let mut rgba = image.into_rgba8();
    if let Some(raw) = profile
        && raw != SRGB
    {
        use moxcms::{ColorProfile, DataColorSpace, Layout};
        let profile = ColorProfile::new_from_slice(&raw).context("Invalid ICC profile")?;
        let layout = match profile.color_space {
            DataColorSpace::Rgb => Layout::Rgba,
            DataColorSpace::Gray => Layout::GrayAlpha,
            _ => anyhow::bail!("Unsupported ICC color space. Convert the image to sRGB first."),
        };
        let transform = profile
            .create_transform_8bit(
                layout,
                &ColorProfile::new_srgb(),
                Layout::Rgba,
                Default::default(),
            )
            .context("Unsupported ICC profile")?;
        let mut row = vec![0; rgba.width() as usize * 4];
        for pixels in rgba.chunks_exact_mut(row.len()) {
            if layout == Layout::GrayAlpha {
                for (pair, px) in row
                    .as_chunks_mut::<2>()
                    .0
                    .iter_mut()
                    .zip(pixels.as_chunks::<4>().0)
                {
                    pair.copy_from_slice(&[px[0], px[3]]);
                }
                transform.transform(&row[..pixels.len() / 2], pixels)?;
            } else {
                row.copy_from_slice(pixels);
                transform.transform(&row, pixels)?;
            }
        }
    }
    Ok(rgba)
}
fn camera(bytes: &[u8]) -> Option<String> {
    use exif::{In, Tag};
    let exif = exif::Reader::new()
        .read_from_container(&mut Cursor::new(bytes))
        .ok()?;
    let get = |tag| {
        exif.get_field(tag, In::PRIMARY).map(|f| {
            f.display_value()
                .with_unit(&exif)
                .to_string()
                .trim_matches('"')
                .to_owned()
        })
    };
    let fields = [
        get(Tag::Model).or_else(|| get(Tag::Make)),
        get(Tag::FocalLength),
        get(Tag::FNumber),
        get(Tag::ExposureTime),
        get(Tag::PhotographicSensitivity).map(|n| format!("ISO {n}")),
    ];
    Some(fields.into_iter().flatten().collect::<Vec<_>>().join(" · "))
}
fn read(path: &Path) -> Result<Vec<u8>> {
    ensure!(fs::metadata(path)?.is_file(), "Choose a regular file.");
    let file = fs::File::open(path)?;
    let mut bytes = vec![];
    file.take(256 * 1024 * 1024 + 1).read_to_end(&mut bytes)?;
    ensure!(
        bytes.len() <= 256 * 1024 * 1024,
        "Image too large. Choose up to 256 MiB."
    );
    Ok(bytes)
}
pub fn reference(path: &Path) -> Result<Profile> {
    Profile::analyze(&decode(&read(path)?)?).context("No visible pixels in reference.")
}
pub fn open(input: Input, dir: &Path) -> Result<Photo> {
    let (img, hash, name, camera, path) = match input {
        Input::File(path) => {
            let bytes = read(&path)?;
            let img = decode(&bytes)?;
            let hash = Sha256::digest(&bytes);
            let name = path
                .file_name()
                .unwrap_or_default()
                .to_string_lossy()
                .to_string();
            (
                img,
                hash,
                name,
                camera(&bytes).unwrap_or_default(),
                Some(path),
            )
        }
        Input::Clipboard => {
            let mut clipboard = arboard::Clipboard::new()?;
            // Finder also publishes a TIFF icon. Prefer the actual document,
            // retaining its ICC profile, edit key and overwrite protection.
            #[cfg(target_os = "macos")]
            if let Ok(files) = clipboard.get().file_list() {
                let path = files
                    .into_iter()
                    .find(|p| {
                        p.extension().and_then(|s| s.to_str()).is_some_and(|s| {
                            ["jpg", "jpeg", "png"]
                                .iter()
                                .any(|ext| s.eq_ignore_ascii_case(ext))
                        })
                    })
                    .context("Copy a JPEG or PNG file.")?;
                return open(Input::File(path), dir);
            }
            let clip = clipboard.get_image()?.to_owned_img();
            let (w, h) = (u32::try_from(clip.width)?, u32::try_from(clip.height)?);
            check_size([w, h])?;
            let mut digest = Sha256::new();
            digest.update(w.to_le_bytes());
            digest.update(h.to_le_bytes());
            digest.update(&clip.bytes);
            (
                RgbaImage::from_raw(w, h, clip.bytes.into_owned())
                    .context("Invalid clipboard image")?,
                digest.finalize(),
                "image.png".into(),
                String::new(),
                None,
            )
        }
    };
    let image = Arc::new(img);
    let full = size(&image);
    let small = fit(full, 2560);
    let preview = if full == small {
        image.clone()
    } else {
        Arc::new(resize(&image, small))
    };
    let profile = Profile::analyze(&image);
    Ok(Photo {
        image,
        preview,
        draft: Default::default(),
        name,
        camera,
        path,
        profile,
        key: dir.join(format!("{hash:x}.json")),
    })
}
impl Photo {
    pub fn live_source(&self, edits: &Edits) -> &RgbaImage {
        let [w, h] = size(&self.preview);
        let l = &edits.lab;
        let t = &edits.tone;
        let heavy = l.displaces()
            || l.character != 0
            || l.display != 0
            || l.quantization != 0
            || edits.masks.len() > 1
            || edits.masks.iter().any(|m| m.tool == 2 || m.blur > 0.)
            || t.dither.enabled
            || t.sharpness > 0.
            || t.clarity > 0.
            || t.noise_reduction > 0.
            || t.blur > 0.
            || t.bloom > 0.
            || t.halation > 0.
            || t.chromatic_aberration > 0.;
        if heavy && w.max(h) > 1280 && w * h >= 1_000_000 {
            self.draft
                .get_or_init(|| resize(&self.preview, fit([w, h], 1280)))
        } else {
            &self.preview
        }
    }

    pub fn size(&self) -> Size {
        size(&self.image)
    }
    pub fn restore(&self) -> Result<(Edits, Document)> {
        let Some(raw) = read_optional(&self.key, MAX_DOCUMENT)? else {
            return Ok((Edits::default(), Document::default()));
        };
        let (edits, revision) = if let Ok(doc) = serde_json::from_slice::<SavedEdits>(&raw) {
            ensure!(
                doc.version == 1 && doc.size == self.size() && doc.revision > 0,
                "Unsupported document"
            );
            (doc.edits, doc.revision)
        } else {
            // The first native version saved plain Edits without a header.
            let legacy: serde_json::Value = serde_json::from_slice(&raw)?;
            ensure!(
                legacy.get("version").is_none(),
                "Unsupported document version"
            );
            (serde_json::from_value(legacy)?, 0)
        };
        validate(&edits, self.size())?;
        Ok((
            edits,
            Document {
                hash: Some(Sha256::digest(&raw).into()),
                revision,
            },
        ))
    }
}

const MAX_DOCUMENT: u64 = 32 * 1024 * 1024;
pub const MAX_LIBRARY: u64 = 4 * 1024 * 1024;
pub const MAX_PRESETS: usize = 2048;
pub fn read_optional(path: &Path, limit: u64) -> Result<Option<Vec<u8>>> {
    if !path.try_exists()? {
        return Ok(None);
    }
    let metadata = fs::symlink_metadata(path)?;
    ensure!(
        metadata.is_file() && metadata.len() <= limit,
        "Invalid or oversized profile file"
    );
    let mut bytes = Vec::new();
    fs::File::open(path)?
        .take(limit + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() as u64 <= limit, "Profile file too large");
    Ok(Some(bytes))
}

#[derive(serde::Serialize, serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct SavedEdits {
    version: u32,
    size: Size,
    revision: u64,
    edits: Edits,
}
#[derive(Default, Debug)]
pub struct Document {
    hash: Option<[u8; 32]>,
    revision: u64,
}
impl Document {
    pub fn save(&mut self, path: &Path, size: Size, edits: &Edits) -> Result<()> {
        validate(edits, size)?;
        let revision = self.revision.checked_add(1).context("Invalid revision")?;
        let raw = serde_json::to_vec(&SavedEdits {
            version: 1,
            size,
            revision,
            edits: edits.clone(),
        })?;
        ensure!(
            raw.len() as u64 <= MAX_DOCUMENT,
            "Too many edits. Export a copy instead."
        );
        let matches = |bytes: &Option<Vec<u8>>| -> Result<()> {
            ensure!(
                bytes.as_ref().map(|b| <[u8; 32]>::from(Sha256::digest(b))) == self.hash,
                "Saved edits changed. Reopen the original before saving."
            );
            Ok(())
        };
        let old = read_optional(path, MAX_DOCUMENT)?;
        matches(&old)?;
        let mut temp = tempfile::NamedTempFile::new_in(path.parent().context("Missing folder")?)?;
        temp.write_all(&raw)?;
        temp.as_file().sync_all()?;
        if let Some(bytes) = old {
            atomic_write(&path.with_extension("json.bak"), |f| {
                Ok(f.write_all(&bytes)?)
            })?;
            matches(&read_optional(path, MAX_DOCUMENT)?)?;
            temp.persist(path)?;
        } else {
            temp.persist_noclobber(path)?;
        }
        self.hash = Some(Sha256::digest(&raw).into());
        self.revision = revision;
        Ok(())
    }
}

pub fn validate(e: &Edits, size: Size) -> Result<()> {
    let [w, h] = e.geo.bounds(size);
    let [x, y, a, b] = e.geo.frame(size);
    let l = &e.lab;
    ensure!(
        a > 0
            && b > 0
            && a <= w
            && b <= h
            && x <= w - a
            && y <= h - b
            && e.geo.aspect < 9
            && e.geo.turns < 4
            && e.geo.straighten.abs() <= 45.
            && e.geo.vertical.abs() <= 100.
            && e.geo.horizontal.abs() <= 100.
            && l.cell.is_none_or(|n| (8.0..=64.0).contains(&n))
            && l.display <= 7
            && l.character <= 4
            && l.direction <= 3
            && l.intensity >= 0.
            && l.intensity <= 100.
            && (4.0..=128.0).contains(&l.block)
            && l.axis <= 1
            && l.key <= 2
            && l.quantization <= 2
            && (2.0..=16.0).contains(&l.count)
            && (2..=16).contains(&l.colors.len())
            && [l.threshold, l.amount, l.persistence]
                .iter()
                .all(|v| (0.0..=100.0).contains(v))
            && (0.0..=9999.0).contains(&l.seed)
            && e.masks.len() <= 4096
            && e.masks.iter().all(|m| m.valid(size))
            && e.tone.valid(),
        "Invalid saved edits"
    );
    Ok(())
}
pub fn copy_name(name: &str, jpeg: bool) -> String {
    let stem = Path::new(name)
        .file_stem()
        .unwrap_or_default()
        .to_string_lossy();
    let suffix = if jpeg { "-edited.jpg" } else { "-edited.png" };
    let mut clean = String::new();
    for c in stem.trim().chars() {
        let c = if c.is_control()
            || "<>:\"/\\|?*".contains(c)
            || matches!(c,'\u{202a}'..='\u{202e}'|'\u{2066}'..='\u{2069}'|'\u{200e}'|'\u{200f}'|'\u{061c}'|'\u{2060}'|'\u{feff}')
        {
            '_'
        } else {
            c
        };
        if clean.len() + c.len_utf8() + suffix.len() > 255 {
            break;
        }
        clean.push(c)
    }
    let stem = clean.trim_end_matches([' ', '.']);
    format!("{}{suffix}", if stem.is_empty() { "image" } else { stem })
}
pub fn valid_size([w, h]: Size, original: Size) -> bool {
    w > 0 && h > 0 && ([w, h] == original || w <= 16384 && h <= 16384 && w * h <= 64_000_000)
}
pub struct Destination {
    pub path: PathBuf,
    before: Option<fs::Metadata>,
}
impl Destination {
    pub fn capture(path: PathBuf) -> Result<Self> {
        let before = match fs::symlink_metadata(&path) {
            Ok(m) => {
                ensure!(m.is_file(), "Choose a regular file");
                Some(m)
            }
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
            Err(e) => return Err(e.into()),
        };
        Ok(Self { path, before })
    }
}
pub fn export(
    photo: &Photo,
    e: &Edits,
    destination: Destination,
    target: Size,
    jpeg: bool,
    quality: u8,
    cancel: &AtomicBool,
) -> Result<()> {
    let path = &destination.path;
    let destination = destination.before;
    let ext = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    ensure!(
        if jpeg {
            ext == "jpg" || ext == "jpeg"
        } else {
            ext == "png"
        },
        "Choose a matching file extension."
    );
    if let Some(src) = &photo.path {
        ensure!(
            src != path && (!path.exists() || src.canonicalize()? != path.canonicalize()?),
            "Choose a different file to keep the original."
        )
    }
    ensure!(
        valid_size(target, e.geo.size(photo.size())),
        "Invalid output size."
    );
    let check = || {
        ensure!(!cancel.load(Ordering::Acquire), "Export cancelled");
        Ok(())
    };
    check()?;
    let mut img = render(&photo.image, e, photo.size(), false);
    check()?;
    if size(&img) != target {
        img = resize(&img, target)
    }
    let mut temp = tempfile::NamedTempFile::new_in(path.parent().context("Missing folder")?)?;
    {
        let mut out = BufWriter::new(temp.as_file_mut());
        if jpeg {
            let mut rgb = Vec::with_capacity(img.len() / 4 * 3);
            for p in img.pixels() {
                for c in 0..3 {
                    rgb.push(255 - (((255 - p[c]) as u32 * p[3] as u32 + 127) / 255) as u8)
                }
            }
            let mut encoder = JpegEncoder::new_with_quality(&mut out, quality);
            encoder.set_icc_profile(SRGB.to_vec())?;
            encoder.encode(&rgb, target[0], target[1], ExtendedColorType::Rgb8)?;
        } else {
            let mut encoder = PngEncoder::new(&mut out);
            encoder.set_icc_profile(SRGB.to_vec())?;
            encoder.write_image(&img, target[0], target[1], ExtendedColorType::Rgba8)?
        }
        out.flush()?;
    }
    check()?;
    temp.as_file().sync_all()?;
    check()?;
    if let Some(before) = destination {
        let now = fs::symlink_metadata(path)?;
        ensure!(
            now.is_file() && now.len() == before.len() && now.modified()? == before.modified()?,
            "Destination changed. Choose a new file."
        );
        temp.persist(path)?;
    } else {
        temp.persist_noclobber(path)?;
    }
    Ok(())
}

// Commit each request in one rename so a watcher never sees a partial path.
pub fn watch_requests(
    dir: &Path,
    wake: impl Fn() + Send + 'static,
) -> notify::Result<notify::RecommendedWatcher> {
    use notify::Watcher;
    let mut watcher = notify::recommended_watcher(move |result: notify::Result<notify::Event>| {
        if let Ok(event) = result
            && event
                .paths
                .iter()
                .any(|p| p.extension().is_some_and(|s| s == "open-request"))
        {
            wake();
        }
    })?;
    watcher.watch(dir, notify::RecursiveMode::NonRecursive)?;
    Ok(watcher)
}

pub fn activate(dir: &Path, path: Option<PathBuf>) -> Result<()> {
    let path = path.map(std::path::absolute).transpose()?;
    let mut temp = tempfile::NamedTempFile::new_in(dir)?;
    serde_json::to_writer(&mut temp, &path)?;
    let target = temp.path().with_extension("open-request");
    temp.persist_noclobber(target)?;
    Ok(())
}
pub fn requests(dir: &Path) -> Result<Vec<Option<PathBuf>>> {
    let mut entries = fs::read_dir(dir)?
        .filter_map(Result::ok)
        .filter(|e| e.path().extension().is_some_and(|s| s == "open-request"))
        .collect::<Vec<_>>();
    entries.sort_by_key(|e| e.metadata().and_then(|m| m.modified()).ok());
    let mut paths = Vec::new();
    for entry in entries {
        let file = entry.path();
        if let Some(raw) = read_optional(&file, 256 * 1024)? {
            fs::remove_file(file)?;
            paths.push(serde_json::from_slice(&raw)?);
        }
    }
    Ok(paths)
}
