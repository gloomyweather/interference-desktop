//! Import the Electron 0.1 profile. All LevelDB recovery happens on an in-memory copy.
use crate::{files, model::*, panels::Panels};
use anyhow::{Context, Result, bail, ensure};
use rusty_leveldb::{Cmp, DB, LdbIterator};
use serde::Deserialize;
use std::{cmp::Ordering, fs, io::Write, path::Path, rc::Rc, sync::Arc};

const LIMIT: u64 = 128 * 1024 * 1024;

// Only iterate the fixed-size binary SHA-256 keys of the documents store.
// For this store, keys within the same prefix sort by their binary bytes.
struct DocumentOrder;
impl Cmp for DocumentOrder {
    fn id(&self) -> &'static str {
        "idb_cmp1"
    }
    fn cmp(&self, a: &[u8], b: &[u8]) -> Ordering {
        a.cmp(b)
    }
    fn find_shortest_sep(&self, a: &[u8], _: &[u8]) -> Vec<u8> {
        a.to_vec()
    }
    fn find_short_succ(&self, a: &[u8]) -> Vec<u8> {
        a.to_vec()
    }
}

fn snapshot(path: &Path, indexed: bool) -> Result<DB> {
    let mut options = rusty_leveldb::in_memory();
    options.create_if_missing = false;
    options.paranoid_checks = true;
    if indexed {
        options.cmp = Rc::new(Box::new(DocumentOrder));
    }
    let mut remaining = LIMIT;
    let base = Path::new("snapshot");
    for entry in fs::read_dir(path)? {
        let entry = entry?;
        let name = entry.file_name();
        let s = name.to_string_lossy();
        if s != "CURRENT"
            && !s.starts_with("MANIFEST-")
            && ![".log", ".ldb", ".sst"]
                .iter()
                .any(|suffix| s.ends_with(suffix))
        {
            continue;
        }
        let data = files::read_optional(&entry.path(), remaining)?
            .context("Profile changed during import")?;
        remaining -= data.len() as u64;
        options
            .env
            .open_writable_file(&base.join(name))?
            .write_all(&data)?;
    }
    Ok(DB::open(base, options)?)
}

fn choice(name: &str, names: &[&str]) -> Result<usize> {
    names
        .iter()
        .position(|v| *v == name)
        .context("Unknown editor option")
}
#[derive(Deserialize)]
struct Transfer {
    light: f64,
    color: f64,
    red: f64,
    green: f64,
    blue: f64,
}
impl Transfer {
    fn values(self) -> [f64; 5] {
        [self.light, self.color, self.red, self.green, self.blue]
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Dithering {
    enabled: bool,
    method: String,
    palette: String,
    pixel_size: f64,
    intensity: f64,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Adjustments {
    exposure: f64,
    brilliance: f64,
    brightness: f64,
    contrast: f64,
    highlights: f64,
    shadows: f64,
    whites: f64,
    blacks: f64,
    saturation: f64,
    vibrance: f64,
    warmth: f64,
    tint: f64,
    sharpness: f64,
    clarity: f64,
    noise_reduction: f64,
    vignette: f64,
    grain: f64,
    blur: f64,
    halation: f64,
    bloom: f64,
    chromatic_aberration: f64,
    black_and_white: bool,
    grain_seed: i64,
    dithering: Dithering,
    transfer: Option<Transfer>,
    palette_transfer: Option<Transfer>,
}
impl Adjustments {
    fn convert(self) -> Result<Tone> {
        let d = self.dithering;
        let tone = Tone {
            exposure: self.exposure,
            brilliance: self.brilliance,
            brightness: self.brightness,
            contrast: self.contrast,
            highlights: self.highlights,
            shadows: self.shadows,
            whites: self.whites,
            blacks: self.blacks,
            saturation: self.saturation,
            vibrance: self.vibrance,
            warmth: self.warmth,
            tint: self.tint,
            sharpness: self.sharpness,
            clarity: self.clarity,
            noise_reduction: self.noise_reduction,
            vignette: self.vignette,
            grain: self.grain,
            blur: self.blur,
            halation: self.halation,
            bloom: self.bloom,
            chromatic_aberration: self.chromatic_aberration,
            black_and_white: self.black_and_white,
            grain_seed: (self.grain_seed as u32 != 0x68bc21eb).then_some(self.grain_seed as u32),
            before_tone: self.transfer.map(Transfer::values),
            transfer: self.palette_transfer.map(Transfer::values),
            dither: Dither {
                enabled: d.enabled,
                size: d.pixel_size,
                intensity: d.intensity,
                method: choice(
                    &d.method,
                    &["bayer", "floydSteinberg", "atkinson", "blueNoise"],
                )?,
                palette: choice(
                    &d.palette,
                    &["grayscale4", "monochrome", "gameBoy", "retro16"],
                )?,
            },
        };
        ensure!(tone.valid(), "Invalid adjustments");
        Ok(tone)
    }
}
#[derive(Deserialize)]
struct Rect {
    x: u32,
    y: u32,
    width: u32,
    height: u32,
}
#[derive(Deserialize)]
struct Transform {
    turns: u8,
    mirrored: bool,
    aspect: String,
    straighten: f64,
    horizontal: f64,
    vertical: f64,
    crop: Option<Rect>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Effects {
    sorting: bool,
    sort_axis: String,
    sort_key: String,
    sort_threshold: f64,
    quantization: String,
    palette_size: f64,
    custom_colors: Vec<u32>,
    datamosh: bool,
    mosh_amount: f64,
    mosh_block: f64,
    permutation: bool,
    permutation_direction: String,
    permutation_amount: f64,
    permutation_seed: f64,
    character: String,
    character_size: Option<f64>,
    display: String,
    persistence: f64,
}
impl Effects {
    fn convert(self) -> Result<Lab> {
        ensure!(
            self.custom_colors.iter().all(|n| *n <= 0xffffff),
            "Invalid color"
        );
        Ok(Lab {
            sorting: self.sorting,
            axis: choice(&self.sort_axis, &["rows", "columns"])?,
            key: choice(&self.sort_key, &["brightness", "hue", "saturation"])?,
            threshold: self.sort_threshold,
            quantization: choice(&self.quantization, &["off", "automatic", "custom"])?,
            count: self.palette_size,
            colors: self
                .custom_colors
                .into_iter()
                .map(|n| {
                    let [_, r, g, b] = n.to_be_bytes();
                    [r, g, b]
                })
                .collect(),
            mosh: self.datamosh,
            amount: self.mosh_amount,
            block: self.mosh_block,
            permutation: self.permutation,
            direction: choice(
                &self.permutation_direction,
                &["right", "left", "down", "up"],
            )?,
            intensity: self.permutation_amount,
            seed: self.permutation_seed,
            cell: self.character_size,
            persistence: self.persistence,
            character: choice(
                &self.character,
                &["off", "ascii", "braille", "blocks", "ansi"],
            )?,
            display: choice(
                &self.display,
                &[
                    "off",
                    "macintosh",
                    "gameBoy",
                    "cga",
                    "ega",
                    "teletext",
                    "crt",
                    "eInk",
                ],
            )?,
        })
    }
}
#[derive(Deserialize)]
struct Coord {
    x: f64,
    y: f64,
}
#[derive(Deserialize)]
struct Stroke {
    points: Vec<Coord>,
    diameter: f64,
    feather: f64,
}
impl Stroke {
    fn convert(self) -> BrushStroke {
        BrushStroke {
            points: self.points.into_iter().map(|p| [p.x, p.y]).collect(),
            diameter: self.diameter,
            feather: self.feather,
        }
    }
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Area {
    center: Coord,
    radius_x: f64,
    radius_y: f64,
    feather: f64,
}
#[derive(Deserialize)]
struct Local {
    tool: String,
    strokes: Option<Vec<Stroke>>,
    stroke: Option<Stroke>,
    area: Option<Area>,
    donor: Option<Coord>,
    exposure: Option<f64>,
    saturation: Option<f64>,
    blur: Option<f64>,
    strength: Option<f64>,
}
impl Local {
    fn convert(self) -> Result<Arc<Mask>> {
        let mut m = Mask {
            tool: choice(&self.tool, &["brush", "selective", "healing", "redEye"])?,
            ..Mask::default()
        };
        if m.tool < 2 {
            m.exposure = self.exposure.context("Missing exposure")?;
        }
        if m.tool == 1 {
            m.saturation = self.saturation.context("Missing saturation")?;
            m.blur = self.blur.context("Missing blur")?;
        }
        if m.tool == 3 {
            m.strength = self.strength.context("Missing strength")?;
        }
        if m.tool % 2 == 1 {
            let area = self.area.context("Missing area")?;
            let Coord { x, y } = area.center;
            let (rx, ry) = (area.radius_x, area.radius_y);
            m.points = vec![[x - rx, y - ry], [x + rx, y + ry]];
            m.feather = area.feather;
        } else {
            let mut strokes = if m.tool == 2 {
                let p = self.donor.context("Missing donor")?;
                m.donor = Some([p.x, p.y]);
                vec![self.stroke.context("Missing stroke")?]
            } else {
                self.strokes.context("Missing strokes")?
            };
            let last = strokes.pop().context("Empty strokes")?.convert();
            m.points = last.points;
            m.diameter = last.diameter;
            m.feather = last.feather;
            m.strokes = strokes.into_iter().map(|s| Arc::new(s.convert())).collect();
        }
        Ok(Arc::new(m))
    }
}
#[derive(Deserialize)]
struct State {
    adjustments: Adjustments,
    geometry: Transform,
    lab: Effects,
    local: Vec<Local>,
}
#[derive(Deserialize)]
struct Snapshot {
    version: u32,
    revision: u64,
    width: u32,
    height: u32,
    edits: State,
}
fn decode(raw: &[u8]) -> Result<(Size, Edits)> {
    // LevelDB record version (varint), Blink envelope, V8 value.
    let offset = raw
        .iter()
        .take(10)
        .position(|n| n & 128 == 0)
        .context("Invalid record")?
        + 1;
    let mut bytes = &raw[offset..];
    let decompressed;
    if bytes.starts_with(&[0xff, 0x11, 2]) {
        ensure!(
            snap::raw::decompress_len(&bytes[3..])? <= 32 * 1024 * 1024,
            "Oversized record"
        );
        decompressed = snap::raw::Decoder::new().decompress_vec(&bytes[3..])?;
        bytes = &decompressed;
    }
    ensure!(
        bytes.starts_with(&[255, 21, 254]) && bytes.len() >= 18,
        "Unknown Blink envelope"
    );
    let doc: Snapshot = serde_v8vs::from_slice(&bytes[15..], Default::default())?;
    ensure!(doc.version == 1 && doc.revision > 0, "Unsupported document");
    let size = [doc.width, doc.height];
    files::check_size(size)?;
    let g = doc.edits.geometry;
    let edits = Edits {
        geo: Geometry {
            turns: g.turns,
            mirror: g.mirrored,
            aspect: choice(&g.aspect, &RATIOS)?,
            straighten: g.straighten,
            vertical: g.vertical,
            horizontal: g.horizontal,
            crop: g.crop.map(|r| [r.x, r.y, r.width, r.height]),
        },
        tone: doc.edits.adjustments.convert()?,
        lab: doc.edits.lab.convert()?,
        masks: doc
            .edits
            .local
            .into_iter()
            .map(Local::convert)
            .collect::<Result<_>>()?,
    };
    files::validate(&edits, size)?;
    Ok((size, edits))
}

#[derive(Deserialize)]
struct Library {
    version: u32,
    presets: Vec<Entry>,
}
#[derive(Deserialize)]
struct Entry {
    name: String,
    values: Adjustments,
}
fn library(bytes: &[u8]) -> Result<Vec<Preset>> {
    ensure!(
        bytes.len() as u64 <= files::MAX_LIBRARY,
        "Preset library too large"
    );
    let s = match bytes.split_first() {
        Some((1, raw)) => raw.iter().map(|b| char::from(*b)).collect::<String>(),
        Some((0, raw)) if raw.len() % 2 == 0 => String::from_utf16(
            &raw.as_chunks::<2>()
                .0
                .iter()
                .map(|p| u16::from_le_bytes([p[0], p[1]]))
                .collect::<Vec<_>>(),
        )?,
        _ => bail!("Unknown preset encoding"),
    };
    let lib: Library = serde_json::from_str(&s)?;
    ensure!(
        lib.version == 1 && lib.presets.len() <= files::MAX_PRESETS,
        "Unsupported preset library"
    );
    lib.presets
        .into_iter()
        .map(|p| {
            ensure!(
                !p.name.is_empty()
                    && p.name.trim() == p.name
                    && p.name.encode_utf16().count() <= 48,
                "Invalid preset name"
            );
            Ok(Preset {
                name: p.name,
                values: p.values.convert()?,
            })
        })
        .collect()
}

pub fn import(root: &Path, dir: &Path) -> Result<String> {
    let docs = root.join("IndexedDB/interference_editor_0.indexeddb.leveldb");
    let local = root.join("Local Storage/leveldb");
    ensure!(
        docs.is_dir() || local.is_dir(),
        "Choose the Interference 0.1 profile folder."
    );
    let mut added = 0;
    let mut skipped = 0;
    let mut invalid = 0;
    let mut presets = 0;
    if local.is_dir() {
        let mut db = snapshot(&local, false)?;
        if let Some(raw) = db.get(b"_interference://editor\0\x01interference.presets") {
            let list = library(&raw)?;
            (presets, skipped) = Panels::load(dir).merge(dir, list)?;
        }
    }
    if docs.is_dir() {
        let mut db = snapshot(&docs, true)?;
        let mut iter = db.new_iter()?;
        while let Some((key, value)) = iter.next() {
            if key.len() != 38 || key[..6] != [0, 1, 1, 1, 6, 32] {
                continue;
            }
            let hash = key[6..]
                .iter()
                .map(|n| format!("{n:02x}"))
                .collect::<String>();
            let path = dir.join(format!("{hash}.json"));
            if path.try_exists()? {
                skipped += 1;
                continue;
            }
            let Ok((size, e)) = decode(&value) else {
                invalid += 1;
                continue;
            };
            files::Document::default().save(&path, size, &e)?;
            added += 1;
        }
    }
    ensure!(
        added + presets + skipped + invalid > 0,
        "No compatible edits or presets found."
    );
    Ok(format!(
        "Imported {added} documents and {presets} presets. Skipped {skipped} existing and {invalid} unreadable entries. Reopen the original to load edits."
    ))
}
