use crate::{
    model::*,
    render::{Projection, sample},
    tone::*,
};
use image::{Rgba, RgbaImage};
use rayon::prelude::*;
use std::sync::Arc;

// Running sums for both box and triangular kernels. Replicate edge pixels.
fn scan(
    len: usize,
    r: isize,
    tent: bool,
    read: impl Fn(usize) -> [f64; 4],
    mut emit: impl FnMut(usize, [f64; 4]),
) {
    let get = |j: isize| read(j.clamp(0, len as isize - 1) as usize);
    let mut sum = [0.; 4];
    let mut delta = [0.; 4];
    for j in -r..=r {
        let s = get(j);
        for c in 0..4 {
            sum[c] += s[c] * if tent { (r + 1 - j.abs()) as f64 } else { 1. };
            delta[c] += if j > 0 { s[c] } else { -s[c] };
        }
    }
    for j in 0..len as isize {
        emit(j as usize, sum);
        let (enter, leave) = (get(j + r + 1), get(j - r));
        if tent {
            let middle = get(j + 1);
            for c in 0..4 {
                delta[c] += enter[c];
                sum[c] += delta[c];
                delta[c] += leave[c] - 2. * middle[c]
            }
        } else {
            for c in 0..4 {
                sum[c] += enter[c] - leave[c]
            }
        }
    }
}
// Bound scratch memory by processing horizontal bands with a halo.
fn filter(
    img: &mut RgbaImage,
    r: isize,
    tent: bool,
    apply: impl Fn(u32, u32, &mut Rgba<u8>, [f64; 4]) + Sync,
) {
    let source = img.clone();
    let (w, h) = (img.width() as usize, img.height() as usize);
    let rows = (262144 / w).clamp(32, 256);
    img.par_chunks_mut(w * 4 * rows)
        .enumerate()
        .for_each(|(band, out)| {
            let top = band * rows;
            let bottom = (top + rows).min(h);
            let start = top.saturating_sub(r as usize);
            let end = (bottom + r as usize).min(h);
            let mut tmp = vec![[0u32; 4]; (end - start) * w];
            for y in start..end {
                scan(
                    w,
                    r,
                    tent,
                    |x| {
                        let p = source[(x as u32, y as u32)];
                        let a = p[3] as f64;
                        let [red, g, b] = rgb(&p);
                        if tent {
                            let l = light([red, g, b]);
                            [
                                (l * ((l - 151.) / 104.).max(0.).powi(2)).round() * a,
                                0.,
                                0.,
                                a,
                            ]
                        } else {
                            [red * a, g * a, b * a, a]
                        }
                    },
                    |x, v| tmp[(y - start) * w + x] = v.map(|n| n as u32),
                )
            }
            for x in 0..w {
                scan(
                    end - start,
                    r,
                    tent,
                    |y| tmp[y * w + x].map(f64::from),
                    |row, v| {
                        let y = start + row;
                        if y < top || y >= bottom {
                            return;
                        }
                        let pos = 4 * ((y - top) * w + x);
                        let p = <Rgba<u8> as image::Pixel>::from_slice_mut(&mut out[pos..pos + 4]);
                        let k = v[3].max(1.);
                        let f = |val: f64| (val / k) as f32 as f64;
                        apply(
                            x as u32,
                            y as u32,
                            p,
                            [
                                f(v[0]),
                                f(v[1]),
                                f(v[2]),
                                (v[3] / (2 * r + 1).pow(2) as f64) as f32 as f64,
                            ],
                        )
                    },
                )
            }
        })
}
fn blur(p: &mut Rgba<u8>, v: [f64; 4], k: f64) {
    let a = p[3] as f64 * (1. - k);
    let b = v[3] * k;
    for c in 0..3 {
        p[c] = byte((a * p[c] as f64 + b * v[c]) * (1. / (a + b)))
    }
    p[3] = byte(a + b);
}
fn neighbors(img: &mut RgbaImage, k: f64, sharpen: bool) {
    if k == 0. {
        return;
    }
    let src = img.clone();
    let (w, h) = img.dimensions();
    let weights: [f32; 256] =
        std::array::from_fn(|i| (1. / (1. + (i as f64 / 22.).powi(4))) as f32);
    img.par_enumerate_pixels_mut().for_each(|(x, y, p)| {
        let mut sum = rgb(p);
        let mut weight = 1.;
        let mut delta = 0.;
        for pos in [
            (x.saturating_sub(1), y),
            ((x + 1).min(w - 1), y),
            (x, y.saturating_sub(1)),
            (x, (y + 1).min(h - 1)),
        ] {
            if pos == (x, y) {
                continue;
            }
            let q = src[pos];
            if sharpen {
                delta += (light(rgb(p)) - light(rgb(&q))) * q[3] as f64
            } else {
                let distance = (0..3).map(|c| p[c].abs_diff(q[c])).max().unwrap();
                let a = weights[distance as usize] as f64 * q[3] as f64 / 255.;
                weight += a;
                for c in 0..3 {
                    sum[c] += a * q[c] as f64
                }
            }
        }
        for c in 0..3 {
            let n = p[c] as f64;
            p[c] = byte(
                n + if sharpen {
                    k / (400. * 255.) * delta
                } else {
                    k / 100. * (sum[c] / weight - n)
                },
            )
        }
    })
}
pub fn effects(img: &mut RgbaImage, t: &Tone, scale: f64, frame: Crop) {
    let radius = |r: f64| (r * scale).round().max(1.) as isize;
    neighbors(img, t.noise_reduction, false);
    if t.clarity > 0. {
        filter(img, radius(6.), false, |_, _, p, v| {
            let d = light(std::array::from_fn(|i| p[i] as f64 - v[i]));
            let shift = t.clarity / 100. * d / (1. + d.abs() / 24.);
            for i in 0..3 {
                p[i] = byte(p[i] as f64 + shift)
            }
        })
    }
    neighbors(img, t.sharpness, true);
    if t.blur > 0. {
        filter(img, radius(12.), false, |_, _, p, v| {
            blur(p, v, t.blur / 100.)
        })
    }
    for (amount, r, colors) in [(t.halation, 12., [1., 0.27, 0.12]), (t.bloom, 28., [1.; 3])] {
        if amount > 0. {
            filter(img, radius(r), true, |_, _, p, v| {
                let gain = amount / 100. * v[0] / 255.;
                for c in 0..3 {
                    let n = p[c] as f64;
                    p[c] = byte(n + (255. - n) * gain * colors[c])
                }
            })
        }
    }
    if t.chromatic_aberration == 0. && t.vignette == 0. && t.grain == 0. {
        return;
    }
    let src = (t.chromatic_aberration > 0.).then(|| img.clone());
    let [left, top, w, h] = frame.map(f64::from);
    img.par_enumerate_pixels_mut().for_each(|(x, y, p)| {
        let (x, y) = (x as f64, y as f64);
        let (dx, dy) = (
            2. * (x + 0.5 - left) / w - 1.,
            2. * (y + 0.5 - top) / h - 1.,
        );
        if dx.abs() <= 1. && dy.abs() <= 1. {
            if let Some(src) = &src {
                for (c, dir) in [(0, -1.), (2, 1.)] {
                    let k = dir * 10. * scale * t.chromatic_aberration / 100.;
                    let v = sample(
                        src,
                        (x + k * dx).clamp(left, left + w - 1.),
                        (y + k * dy).clamp(top, top + h - 1.),
                    );
                    p[c] = byte((v[c] * v[3] + (255. - v[3]) * p[c] as f64) / 255.);
                }
            }
            let a = ((dx * dx + dy * dy - 0.22) / 1.45).clamp(0., 1.);
            let gain = t.vignette.abs() / 100. * 0.72 * a * a * (3. - 2. * a);
            let end = if t.vignette > 0. { 255. } else { 0. };
            for c in 0..3 {
                let n = p[c] as f64;
                p[c] = byte(n + gain * (end - n))
            }
        }
        if t.grain > 0. {
            let mut s = t.grain_seed.unwrap_or(0x68bc21ebu32)
                ^ ((y / scale) as u32).wrapping_mul(0x9e3779b1)
                ^ ((x / scale) as u32).wrapping_mul(0x85ebca77);
            s = (s ^ (s >> 16)).wrapping_mul(0x7feb352d);
            s = (s ^ (s >> 15)).wrapping_mul(0x846ca68b);
            s ^= s >> 16;
            let noise = ((s & 255) + ((s >> 8) & 255)) as f64 / 255. - 1.;
            let l = light(rgb(p)) / 255.;
            let delta = t.grain / 100. * scale.sqrt() * noise * (8. + 88. * l * (1. - l));
            for c in 0..3 {
                p[c] = byte(p[c] as f64 + delta)
            }
        }
    })
}

fn falloff(d: f64, feather: f64) -> f64 {
    if d > 1. {
        return 0.;
    }
    let k = if feather > 0. {
        ((1. - d) / (feather / 100.)).min(1.)
    } else {
        1.
    };
    k * k * (3. - 2. * k)
}
fn ellipse(m: &Mask, [x, y]: Point) -> f64 {
    let [a, b] = m.points[0];
    let [u, v] = *m.points.last().unwrap();
    let d =
        ((2. * x - a - u) / (a - u).abs().max(1.)).hypot((2. * y - b - v) / (b - v).abs().max(1.));
    falloff(d, m.feather)
}
// Disjoint brush strokes share one exposure. Use their maximum coverage, not
// cumulative exposure. Small bounding boxes keep long strokes cheap to scan.
struct Span<'a> {
    bounds: [f64; 4],
    points: &'a [Point],
    radius: f64,
    feather: f64,
}
impl<'a> Span<'a> {
    fn create(points: &'a [Point], diameter: f64, feather: f64) -> Self {
        let [a, b] = points[0];
        let radius = diameter / 2.;
        let mut bounds = [a, b, a, b];
        for &[x, y] in points {
            bounds = [
                bounds[0].min(x),
                bounds[1].min(y),
                bounds[2].max(x),
                bounds[3].max(y),
            ]
        }
        let [l, t, r, b] = bounds;
        Self {
            bounds: [l - radius, t - radius, r + radius, b + radius],
            points,
            radius,
            feather,
        }
    }
    fn coverage(&self, [x, y]: Point) -> f64 {
        let [l, t, r, b] = self.bounds;
        if x < l || x > r || y < t || y > b {
            return 0.;
        }
        let [a, b] = self.points[0];
        let mut d = (x - a).powi(2) + (y - b).powi(2);
        for pair in self.points.windows(2) {
            let [[a, b], [u, v]] = [pair[0], pair[1]];
            let (dx, dy) = (u - a, v - b);
            let t = (((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy).max(f64::EPSILON))
                .clamp(0., 1.);
            d = d.min((x - a - t * dx).powi(2) + (y - b - t * dy).powi(2));
        }
        falloff(d.sqrt() / self.radius, self.feather)
    }
}
fn spans(m: &Mask) -> Vec<Span<'_>> {
    let mut spans = vec![];
    for (points, diameter, feather) in std::iter::once((&m.points, m.diameter, m.feather))
        .chain(m.strokes.iter().map(|s| (&s.points, s.diameter, s.feather)))
    {
        let mut i = 0;
        while i < points.len() {
            let end = (i + 17).min(points.len());
            spans.push(Span::create(&points[i..end], diameter, feather));
            if end == points.len() {
                break;
            }
            i = end - 1;
        }
    }
    spans
}
pub fn local(
    img: &mut RgbaImage,
    src: &RgbaImage,
    map: &Projection,
    scale: f64,
    masks: &[Arc<Mask>],
) {
    let point = |x: u32, y: u32| map.source([(x as f64 + 0.5) / scale, (y as f64 + 0.5) / scale]);
    let texel = |x: f64, y: f64| {
        if x < 0. || y < 0. || x * scale >= src.width() as f64 || y * scale >= src.height() as f64 {
            [0.; 4]
        } else {
            sample(src, x * scale - 0.5, y * scale - 0.5)
        }
    };
    for repair in [true, false] {
        for m in masks
            .iter()
            .filter(|m| !m.points.is_empty() && (m.tool >= 2) == repair)
        {
            let [a, b] = m.points[0];
            let [u, v] = m.donor.unwrap_or([a, b]);
            let mut offset = [0.; 3];
            let mut weight = 0.;
            if m.tool == 2 {
                for i in 0..12 {
                    let (s, c) = (i as f64 * std::f64::consts::PI / 6.).sin_cos();
                    let (x, y) = (c * m.diameter / 2., s * m.diameter / 2.);
                    let (p, q) = (texel(a + x, b + y), texel(u + x, v + y));
                    let w = p[3].min(q[3]);
                    weight += w;
                    for j in 0..3 {
                        offset[j] += w * (p[j] - q[j])
                    }
                }
                if weight > 0. {
                    offset = offset.map(|x| x / weight)
                }
            }
            let levels = levels(m.exposure);
            let spans = spans(m);
            let mut bounds = spans[0].bounds;
            for s in &spans {
                let [l, t, r, b] = s.bounds;
                bounds = [
                    bounds[0].min(l),
                    bounds[1].min(t),
                    bounds[2].max(r),
                    bounds[3].max(b),
                ]
            }
            img.par_enumerate_pixels_mut().for_each(|(x, y, p)| {
                let [x, y] = point(x, y);
                if x < bounds[0] || x > bounds[2] || y < bounds[1] || y > bounds[3] {
                    return;
                }
                let k = if m.tool % 2 == 1 {
                    ellipse(m, [x, y])
                } else {
                    let mut best = 0f64;
                    for s in &spans {
                        best = best.max(s.coverage([x, y]));
                        if best == 1. {
                            break;
                        }
                    }
                    best
                };
                if k == 0. {
                    return;
                }
                match m.tool {
                    2 => {
                        let q = texel(x + u - a, y + v - b);
                        for c in 0..3 {
                            let n = p[c] as f64;
                            p[c] =
                                byte(n + ((q[c] + offset[c]).clamp(0., 255.) - n) * k * q[3] / 255.)
                        }
                    }
                    3 => {
                        let r = p[0] as f64;
                        let excess = r - p[1].max(p[2]) as f64;
                        p[0] = byte(
                            r - excess * ((excess - 8.) / 50.).clamp(0., 1.) * k * m.strength
                                / 100.,
                        )
                    }
                    _ => {
                        let q = rgb(p).map(|n| levels[n as usize] as f64);
                        let l = light(q);
                        for c in 0..3 {
                            let n = p[c] as f64;
                            p[c] = byte(
                                n + ((l + (1. + m.saturation / 100.) * (q[c] - l)).clamp(0., 255.)
                                    - n)
                                    * k,
                            )
                        }
                    }
                }
            })
        }
    }
    if masks.iter().any(|m| m.blur > 0.) {
        filter(
            img,
            (12. * scale).round().max(1.) as isize,
            false,
            |x, y, p, v| {
                for m in masks.iter().filter(|m| m.blur > 0. && !m.points.is_empty()) {
                    let k = ellipse(m, point(x, y)) * m.blur / 100.;
                    if k > 0. {
                        blur(p, v, k)
                    }
                }
            },
        )
    }
}
