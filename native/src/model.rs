use serde::{Deserialize, Serialize};
use std::sync::Arc;
pub type Size = [u32; 2];
pub type Point = [f64; 2];
pub type Crop = [u32; 4];
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
pub struct Edits {
    pub tone: Tone,
    pub geo: Geometry,
    pub lab: Lab,
    pub masks: Vec<Arc<Mask>>,
}
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Tone {
    pub exposure: f64,
    pub brilliance: f64,
    pub brightness: f64,
    pub contrast: f64,
    pub highlights: f64,
    pub shadows: f64,
    pub whites: f64,
    pub blacks: f64,
    pub saturation: f64,
    pub vibrance: f64,
    pub warmth: f64,
    pub tint: f64,
    pub sharpness: f64,
    pub clarity: f64,
    pub noise_reduction: f64,
    pub vignette: f64,
    pub grain: f64,
    pub blur: f64,
    pub halation: f64,
    pub bloom: f64,
    pub chromatic_aberration: f64,
    pub black_and_white: bool,
    pub dither: Dither,
    pub transfer: Option<[f64; 5]>,
    pub before_tone: Option<[f64; 5]>,
    pub grain_seed: Option<u32>,
}
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Dither {
    pub enabled: bool,
    pub method: usize,
    pub palette: usize,
    pub size: f64,
    pub intensity: f64,
}
impl Default for Dither {
    fn default() -> Self {
        Self {
            enabled: false,
            method: 0,
            palette: 0,
            size: 1.,
            intensity: 100.,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Preset {
    pub name: String,
    pub values: Tone,
}

impl Tone {
    pub fn valid(&self) -> bool {
        let d = &self.dither;
        self.exposure.abs() <= 5.
            && [
                self.brilliance,
                self.brightness,
                self.contrast,
                self.highlights,
                self.shadows,
                self.whites,
                self.blacks,
                self.saturation,
                self.vibrance,
                self.warmth,
                self.tint,
                self.vignette,
            ]
            .iter()
            .all(|n| n.abs() <= 100.)
            && [
                self.sharpness,
                self.clarity,
                self.noise_reduction,
                self.grain,
                self.blur,
                self.halation,
                self.bloom,
                self.chromatic_aberration,
                d.intensity,
            ]
            .iter()
            .all(|n| (0.0..=100.0).contains(n))
            && d.method < 4
            && d.palette < 4
            && (1.0..=16.0).contains(&d.size)
            && [self.transfer, self.before_tone]
                .into_iter()
                .flatten()
                .all(|t| {
                    t[..2].iter().all(|n| (0.0..=3.0).contains(n))
                        && t[2..].iter().all(|n| n.abs() <= 1024.)
                })
    }

    pub fn blend(&self, to: &Self, k: f64) -> Self {
        if k <= 0. {
            return self.clone();
        }
        if k >= 100. {
            return to.clone();
        }
        let mix = |a: f64, b: f64| a + (b - a) * k / 100.;
        let mut out = self.clone();
        out.exposure = (mix(self.exposure, to.exposure) * 100.).round() / 100.;
        out.brilliance = mix(self.brilliance, to.brilliance).round();
        out.brightness = mix(self.brightness, to.brightness).round();
        out.contrast = mix(self.contrast, to.contrast).round();
        out.highlights = mix(self.highlights, to.highlights).round();
        out.shadows = mix(self.shadows, to.shadows).round();
        out.whites = mix(self.whites, to.whites).round();
        out.blacks = mix(self.blacks, to.blacks).round();
        out.saturation = mix(self.saturation, to.saturation).round();
        out.vibrance = mix(self.vibrance, to.vibrance).round();
        out.warmth = mix(self.warmth, to.warmth).round();
        out.tint = mix(self.tint, to.tint).round();
        out.sharpness = mix(self.sharpness, to.sharpness).round();
        out.clarity = mix(self.clarity, to.clarity).round();
        out.noise_reduction = mix(self.noise_reduction, to.noise_reduction).round();
        out.vignette = mix(self.vignette, to.vignette).round();
        out.grain = mix(self.grain, to.grain).round();
        out.blur = mix(self.blur, to.blur).round();
        out.halation = mix(self.halation, to.halation).round();
        out.bloom = mix(self.bloom, to.bloom).round();
        out.chromatic_aberration = mix(self.chromatic_aberration, to.chromatic_aberration).round();
        if self.black_and_white != to.black_and_white {
            out.black_and_white = false;
            out.saturation = mix(
                if self.black_and_white {
                    -100.
                } else {
                    self.saturation
                },
                if to.black_and_white {
                    -100.
                } else {
                    to.saturation
                },
            )
            .round();
        }
        let (a, b) = (&self.dither, &to.dither);
        if a.enabled || b.enabled {
            out.dither = if !a.enabled || b.enabled && k >= 50. {
                b
            } else {
                a
            }
            .clone();
            out.dither.intensity = mix(
                if a.enabled { a.intensity } else { 0. },
                if b.enabled { b.intensity } else { 0. },
            )
            .round();
        }
        if k >= 50. {
            out.grain_seed = to.grain_seed;
        }
        if self.before_tone.is_some() || to.before_tone.is_some() {
            let identity = [1., 1., 0., 0., 0.];
            out.before_tone = Some(std::array::from_fn(|i| {
                mix(
                    self.before_tone.unwrap_or(identity)[i],
                    to.before_tone.unwrap_or(identity)[i],
                )
            }));
        }
        if self.transfer.is_some() || to.transfer.is_some() {
            let identity = [1., 1., 0., 0., 0.];
            out.transfer = Some(std::array::from_fn(|i| {
                mix(
                    self.transfer.unwrap_or(identity)[i],
                    to.transfer.unwrap_or(identity)[i],
                )
            }));
        }
        out
    }
}
#[derive(Clone, Debug, Default, PartialEq, Deserialize, Serialize)]
pub struct Geometry {
    pub turns: u8,
    pub mirror: bool,
    pub straighten: f64,
    pub horizontal: f64,
    pub vertical: f64,
    pub crop: Option<Crop>,
    pub aspect: usize,
}
pub const RATIOS: [&str; 9] = [
    "Free", "1:1", "4:5", "3:2", "16:9", "Original", "5:4", "2:3", "9:16",
];
impl Geometry {
    pub fn bounds(&self, [w, h]: Size) -> Size {
        if self.turns % 2 == 1 { [h, w] } else { [w, h] }
    }
    pub fn frame(&self, size: Size) -> Crop {
        let [w, h] = self.bounds(size);
        self.crop.unwrap_or([0, 0, w, h])
    }
    pub fn size(&self, size: Size) -> Size {
        let [_, _, w, h] = self.frame(size);
        [w, h]
    }
    pub fn ratio(&self, source: Size) -> Option<f64> {
        let [w, h] = self.bounds(source);
        Some(match self.aspect {
            1 => 1.,
            2 => 0.8,
            3 => 1.5,
            4 => 16. / 9.,
            5 => w as f64 / h as f64,
            6 => 1.25,
            7 => 2. / 3.,
            8 => 9. / 16.,
            _ => return None,
        })
    }
    pub fn select(&mut self, source: Size, id: usize) {
        if self.aspect == id {
            return;
        }
        self.aspect = id;
        if let Some(r) = self.ratio(source) {
            let [w, h] = self.bounds(source);
            let (a, b) = ((h as f64 * r).round() as u32, (w as f64 / r).round() as u32);
            let (a, b) = (a.clamp(1, w), b.clamp(1, h));
            self.crop =
                (a != w || b != h).then_some([(w - a).div_ceil(2), (h - b).div_ceil(2), a, b]);
        }
    }
    pub fn transform(&mut self, source: Size, action: usize) {
        let [w, h] = self.bounds(source);
        self.crop = self.crop.map(|[x, y, a, b]| match action {
            0 => [h - y - b, x, b, a],
            1 => [w - x - a, y, a, b],
            _ => [x, h - y - b, a, b],
        });
        if action == 0 {
            self.turns = (self.turns + 1) % 4;
            self.aspect = [0, 1, 6, 7, 8, 5, 2, 3, 4][self.aspect];
            (self.horizontal, self.vertical) = (-self.vertical, self.horizontal);
        } else {
            self.turns = (if action == 1 { 4 } else { 6 } - self.turns) % 4;
            self.mirror = !self.mirror;
            self.straighten *= -1.;
            if action == 1 {
                self.horizontal *= -1.
            } else {
                self.vertical *= -1.
            }
        }
    }
}
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Lab {
    pub sorting: bool,
    pub axis: usize,
    pub key: usize,
    pub threshold: f64,
    pub quantization: usize,
    pub count: f64,
    pub colors: Vec<[u8; 3]>,
    pub mosh: bool,
    pub amount: f64,
    pub block: f64,
    pub permutation: bool,
    pub direction: usize,
    pub intensity: f64,
    pub seed: f64,
    pub character: usize,
    pub cell: Option<f64>,
    pub display: usize,
    pub persistence: f64,
}
impl Default for Lab {
    fn default() -> Self {
        Self {
            sorting: false,
            axis: 0,
            key: 0,
            threshold: 0.,
            quantization: 0,
            count: 6.,
            colors: vec![
                [25, 20, 36],
                [104, 73, 97],
                [180, 143, 125],
                [242, 229, 196],
            ],
            mosh: false,
            amount: 65.,
            block: 24.,
            permutation: false,
            direction: 0,
            intensity: 60.,
            seed: 42.,
            character: 0,
            cell: None,
            display: 0,
            persistence: 0.,
        }
    }
}
impl Lab {
    pub fn cell_size(&self, [w, h]: Size) -> f64 {
        self.cell
            .unwrap_or((4. * (w.max(h) as f64 / 288.).round()).clamp(8., 64.))
    }
    pub fn displaces(&self) -> bool {
        self.sorting || self.mosh && self.amount > 0. || self.permutation && self.intensity > 0.
    }
}
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct BrushStroke {
    pub points: Vec<Point>,
    pub diameter: f64,
    pub feather: f64,
}
#[derive(Clone, Debug, PartialEq, Deserialize, Serialize)]
pub struct Mask {
    #[serde(default)]
    pub strokes: Vec<Arc<BrushStroke>>,
    pub tool: usize,
    pub points: Vec<Point>,
    pub donor: Option<Point>,
    pub diameter: f64,
    pub feather: f64,
    pub exposure: f64,
    pub saturation: f64,
    pub blur: f64,
    pub strength: f64,
}
impl Default for Mask {
    fn default() -> Self {
        Self {
            tool: 0,
            strokes: vec![],
            points: vec![],
            donor: None,
            diameter: 24.,
            feather: 50.,
            exposure: 0.,
            saturation: 0.,
            blur: 0.,
            strength: 100.,
        }
    }
}
impl Mask {
    pub fn valid(&self, size: Size) -> bool {
        let point = |[x, y]: Point| {
            x.is_finite()
                && y.is_finite()
                && x.abs() <= size[0] as f64 * 4.
                && y.abs() <= size[1] as f64 * 4.
        };
        let stroke = |p: &[Point], diameter: f64, feather: f64| {
            !p.is_empty()
                && p.len() <= 1_000_000
                && p.iter().copied().all(point)
                && (1.0..=512.0).contains(&diameter)
                && (0.0..=100.0).contains(&feather)
        };
        self.tool < 4
            && stroke(&self.points, self.diameter, self.feather)
            && self.strokes.len() <= 16384
            && self
                .strokes
                .iter()
                .all(|s| stroke(&s.points, s.diameter, s.feather))
            && self.donor.is_none_or(point)
            && (self.tool != 2 || self.donor.is_some())
            && self.exposure.abs() <= 5.
            && self.saturation.abs() <= 100.
            && [self.blur, self.strength]
                .iter()
                .all(|v| (0.0..=100.0).contains(v))
    }
}
#[derive(Default)]
pub struct History {
    pub past: Vec<Edits>,
    pub future: Vec<Edits>,
    pub current: Edits,
    pub start: Option<Edits>,
}
impl History {
    pub fn commit(&mut self) {
        if let Some(start) = self.start.take().filter(|s| *s != self.current) {
            if self.past.len() >= 256 {
                self.past.remove(0);
            }
            self.past.push(start);
            self.future.clear()
        }
    }
    pub fn cancel(&mut self) {
        if let Some(start) = self.start.take() {
            self.current = start
        }
    }
    pub fn step(&mut self, redo: bool) {
        if self.start.is_some() {
            self.cancel();
            return;
        }
        let (from, to) = if redo {
            (&mut self.future, &mut self.past)
        } else {
            (&mut self.past, &mut self.future)
        };
        if let Some(edit) = from.pop() {
            to.push(std::mem::replace(&mut self.current, edit))
        }
    }
}
