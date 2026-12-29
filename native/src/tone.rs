use crate::model::Tone;
use image::{Rgba, RgbaImage};
use rayon::prelude::*;

pub fn byte(v: f64) -> u8 {
    v.round_ties_even() as u8
}
pub fn rgb(p: &Rgba<u8>) -> [f64; 3] {
    [p[0] as f64, p[1] as f64, p[2] as f64]
}
pub fn light([r, g, b]: [f64; 3]) -> f64 {
    0.2126 * r + 0.7152 * g + 0.0722 * b
}
pub fn levels(ev: f64) -> [u8; 256] {
    let gain = ev.exp2();
    std::array::from_fn(|i| {
        let s = i as f64 / 255.;
        let l = gain
            * if s <= 0.04045 {
                s / 12.92
            } else {
                ((s + 0.055) / 1.055).powf(2.4)
            };
        (255.
            * if l <= 0.0031308 {
                12.92 * l
            } else {
                1.055 * l.powf(1. / 2.4) - 0.055
            })
        .round() as u8
    })
}
pub fn apply(img: &mut RgbaImage, t: &Tone) {
    let base = |mut x: f64| {
        let z = 2. * x - 1.;
        x += t.brilliance / 100. * (1. - z * z) * (0.02 + 0.08 * z - 0.30 * z.powi(3));
        let d = if t.brightness > 0. { x } else { 1. - x };
        x += t.brightness * 0.8 / 255. * (1. - d * d);
        x + t.contrast / 100.
            * (x - 0.5)
            * if t.contrast > 0. {
                2. * x * (1. - x)
            } else {
                0.8
            }
    };
    let levels = levels(t.exposure);
    let low = base(0.);
    let range = base(levels[255] as f64 / 255.) - low;
    let curve: [f64; 256] = std::array::from_fn(|i| {
        let x = base(i as f64 / 255.);
        let pos = ((x - low) / range).clamp(0., 1.);
        let h = (2. * pos - 1.).abs();
        let d = if pos < 0.5 { t.shadows } else { t.highlights } / 100. * 0.44 * h * (1. - h);
        let u = 4. * (pos + d);
        255. * (x + range
            * (d + t.whites / 100. * 0.11 * (u - 3.).max(0.).powi(2)
                + t.blacks / 100. * 0.11 * (1. - u).max(0.).powi(2)))
    });
    let (w, b) = (t.warmth * 0.0024, t.tint * 0.0016);
    let lut = [1. + w + b, 1. - b, 1. - w + b].map(|k| levels.map(|x| byte(x as f64 * k)));
    let chroma = if t.black_and_white {
        0.
    } else {
        1. + t.saturation / 100.
    };
    let simple =
        t.vibrance == 0. && chroma == 1. && curve.iter().enumerate().all(|(i, x)| *x == i as f64);
    if simple
        && t.exposure == 0.
        && w == 0.
        && b == 0.
        && t.transfer.is_none()
        && t.before_tone.is_none()
    {
        return;
    }
    let transfer = |p: &mut Rgba<u8>, v: [f64; 5]| {
        let shift = (v[0] - v[1]) * light(rgb(p));
        for i in 0..3 {
            p[i] = byte(v[1] * p[i] as f64 + shift + v[i + 2]);
        }
    };
    img.par_pixels_mut().for_each(|p| {
        if let Some(v) = t.before_tone {
            transfer(p, v);
        }
        for i in 0..3 {
            p[i] = lut[i][p[i] as usize]
        }
        if !simple {
            let c = rgb(p);
            let l = light(c);
            let j = (l as usize).min(254);
            let tone = curve[j] + (l - j as f64) * (curve[j + 1] - curve[j]);
            let [r, g, b] = c;
            let muted = r.min(g).min(b) / r.max(g).max(b).max(1.);
            let scale = chroma * (1. + t.vibrance / 100. * muted * muted);
            for i in 0..3 {
                p[i] = byte(tone + scale * (c[i] - l))
            }
        }
        if let Some(v) = t.transfer {
            transfer(p, v);
        }
    })
}
#[derive(Clone, Copy)]
pub struct Profile {
    mean: [f64; 3],
    l: f64,
    contrast: f64,
    color: f64,
    chroma: f64,
}
fn limit(x: f64, m: f64) -> f64 {
    (x.clamp(-m, m) + 0.5).floor()
}
impl Profile {
    pub fn analyze(img: &RgbaImage) -> Option<Self> {
        let mut sum = [0.; 3];
        let (mut weight, mut l2, mut c2) = (0., 0., 0.);
        for p in img.pixels() {
            let a = p[3] as f64;
            let c = rgb(p);
            let l = light(c);
            weight += a;
            l2 += a * l * l;
            for j in 0..3 {
                sum[j] += a * c[j];
                c2 += a * (c[j] - l).powi(2)
            }
        }
        if weight == 0. {
            return None;
        }
        let mean = sum.map(|v| v / weight);
        let l = light(mean);
        let contrast = (l2 / weight - l * l).max(0.).sqrt();
        let spread = mean.map(|x| (x - l).powi(2)).iter().sum::<f64>();
        let color = ((c2 / weight - spread) / 3.).max(0.).sqrt();
        Some(Self {
            mean,
            l,
            contrast,
            color,
            chroma: (color * color + spread).sqrt(),
        })
    }
    pub fn enhance(self, t: &mut Tone) {
        t.brightness = limit((125. - self.l) * 0.55, 40.);
        t.contrast = limit((65. - self.contrast) * 0.85, 32.);
        t.vibrance = if self.chroma > 0.5 {
            limit((48. - self.chroma) * 0.65, 24.)
        } else {
            0.
        };
        t.shadows = limit((105. - self.l) * 0.3, 18.);
        t.highlights = limit((145. - self.l) * 0.3, 18.);
    }
    pub fn recipe(self) -> Tone {
        let [r, g, b] = self.mean;
        Tone {
            brightness: limit((self.l - 125.) * 0.6, 55.),
            contrast: limit((self.contrast - 58.) * 1.3, 60.),
            warmth: limit((r - b) * 1.5, 85.),
            tint: limit(((r + b) / 2. - g) * 1.6, 70.),
            saturation: limit((self.chroma - 30.) * 1.4, 45.),
            black_and_white: self.color < 1. && r.max(g).max(b) - r.min(g).min(b) < 1.,
            ..Default::default()
        }
    }
    pub fn transfer(self, to: Self) -> [f64; 5] {
        let l = ((to.contrast + 8.) / (self.contrast + 8.)).min(3.);
        let c = ((to.color + 4.) / (self.color + 4.)).min(3.);
        let offset = |i: usize| to.mean[i] - self.mean[i] * c - self.l * (l - c);
        [l, c, offset(0), offset(1), offset(2)]
    }
}
