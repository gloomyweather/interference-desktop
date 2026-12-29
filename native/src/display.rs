use crate::{lab::*, model::*, tone::*};
use image::{Rgba, RgbaImage};
use std::collections::BTreeMap;

fn detail(tones: &[f32], w: u32, i: usize) -> f64 {
    let w = w as usize;
    let mut sum = 0.;
    let mut n = 0.;
    for j in [
        if !i.is_multiple_of(w) {
            i - 1
        } else {
            usize::MAX
        },
        if i % w + 1 < w { i + 1 } else { usize::MAX },
        i.wrapping_sub(w),
        i + w,
    ] {
        if let Some(&v) = tones.get(j).filter(|v| **v >= 0.) {
            sum += v as f64;
            n += 1.
        }
    }
    if n > 0. {
        tones[i] as f64 - sum / n
    } else {
        0.
    }
}
fn glyphs(w: u32, h: u32) -> Vec<(f64, Vec<f32>)> {
    let masks: BTreeMap<char, [u32; 16]> =
        serde_json::from_str(include_str!("../assets/glyphs.json")).unwrap();
    let (sx, sy) = (16. / w as f64, 24. / h as f64);
    let mut result = vec![];
    for bits in masks.values() {
        let mut pixels = vec![];
        let mut total = 0.;
        for y in 0..h {
            for x in 0..w {
                let (l, r, t, b) = (
                    sx * x as f64,
                    sx * (x + 1) as f64,
                    sy * y as f64,
                    sy * (y + 1) as f64,
                );
                let mut area = 0.;
                for j in t as u32..b.ceil() as u32 {
                    for i in l as u32..(r.ceil() as u32).min(16) {
                        if bits[i as usize] & (1 << j) != 0 {
                            area += (r.min((i + 1) as f64) - l.max(i as f64))
                                * (b.min((j + 1) as f64) - t.max(j as f64))
                        }
                    }
                }
                let k = area / (sx * sy);
                total += k;
                pixels.push(k as f32);
            }
        }
        result.push((total / (w * h) as f64, pixels))
    }
    result.sort_by(|a, b| a.0.total_cmp(&b.0));
    result
}
fn gray(p: &mut Rgba<u8>, n: f64) {
    p.0[..3].fill(byte(n))
}
pub fn characters(img: &mut RgbaImage, mode: usize, size: f64) {
    let h = size.round().max(4.) as u32;
    let w = (size * if mode == 4 { 0.65 } else { 0.625 })
        .round()
        .max(2.) as u32;
    let cols = img.width().div_ceil(w);
    let rows = img.height().div_ceil(h);
    let mut tones = vec![];
    let mut masks = vec![];
    if mode == 1 {
        masks = glyphs(w, h);
        for y in 0..rows {
            for x in 0..cols {
                tones.push(cell(img, [x * w, y * h, w, h]).map_or(-1., |(c, _)| lum(c) as f32))
            }
        }
    }
    for j in 0..rows {
        for i in 0..cols {
            let rect = [i * w, j * h, w, h];
            let tile = |x: u32, y: u32, n: u32, m: u32| {
                let left = (x * w).div_ceil(n);
                let top = (y * h).div_ceil(m);
                [
                    i * w + left,
                    j * h + top,
                    ((x + 1) * w).div_ceil(n) - left,
                    ((y + 1) * h).div_ceil(m) - top,
                ]
            };
            match mode {
                1 => {
                    let index = (j * cols + i) as usize;
                    let tone = tones[index] as f64;
                    if tone < 0. {
                        continue;
                    }
                    let level =
                        ((tone - 8. + 0.75 * detail(&tones, cols, index)) / 235.).clamp(0., 1.);
                    let dense = masks.last().unwrap();
                    let (weight, mask) = masks
                        .iter()
                        .find(|g| g.0 >= dense.0 * level.powf(0.72))
                        .unwrap_or(dense);
                    let paper = 5. + 150. * level.powf(2.5);
                    let ink = (252. - paper) * level * dense.0 / weight;
                    paint(img, rect, |x, y, p| {
                        gray(
                            p,
                            paper
                                + mask[(y * w + x) as usize] as f64
                                    * (ink + lum(rgb(p)) - tone).max(0.),
                        )
                    })
                }
                2 => {
                    let (dx, dy) = (w as f64 / 2., h as f64 / 4.);
                    let mut dots = [0f32; 8];
                    let mut darkest = 1f64;
                    for y in 0..4 {
                        for x in 0..2 {
                            if let Some((c, _)) = cell(img, tile(x, y, 2, 4)) {
                                let a = ((lum(c) - 10.) / 235.).clamp(0., 1.);
                                darkest = darkest.min(a);
                                if a.sqrt() > threshold(i * 2 + x, j * 4 + y, true) {
                                    dots[(y * 2 + x) as usize] = a.sqrt() as f32
                                }
                            }
                        }
                    }
                    let paper = 10. + 164. * darkest.powf(1.5);
                    paint(img, rect, |x, y, p| {
                        let (a, b) = (x * 2 / w, y * 4 / h);
                        let cx = dx * (a as f64 + 0.5 + if a == 0 { 0.084 } else { -0.084 });
                        let cy = dy * (b as f64 + 0.5 + 0.06 * (1.5 - b as f64));
                        let k = (dx.min(dy) * 0.4 + 0.5
                            - (x as f64 + 0.5 - cx).hypot(y as f64 + 0.5 - cy))
                        .clamp(0., 1.) as f32;
                        gray(
                            p,
                            paper + (250. - paper) * dots[(b * 2 + a) as usize] as f64 * k as f64,
                        )
                    })
                }
                3 => {
                    let mut values = [-1.; 4];
                    let (mut low, mut high, mut sum, mut count) = (1f64, 0f64, 0., 0.);
                    for k in 0..4 {
                        if let Some((c, _)) = cell(img, tile(k % 2, k / 2, 2, 2)) {
                            let v = (lum(c) / 255.) as f32 as f64;
                            values[k as usize] = v;
                            low = low.min(v);
                            high = high.max(v);
                            sum += v;
                            count += 1.
                        }
                    }
                    if count == 0. {
                        continue;
                    }
                    let mean = sum / count;
                    if high - low > 0.12 {
                        let mut bright = 0.;
                        let mut n = 0.;
                        for v in values {
                            if v >= mean {
                                bright += v;
                                n += 1.
                            }
                        }
                        for k in 0..4 {
                            let value = if values[k as usize] >= mean {
                                bright / n
                            } else {
                                (sum - bright) / (count - n)
                            };
                            paint(img, tile(k % 2, k / 2, 2, 2), |_, _, p| {
                                gray(p, (12. + 232. * value).round())
                            })
                        }
                    } else {
                        let shade = |x: u32, y: u32| {
                            let (px, py) = (x * w.min(4) / w, y * h.min(8) / h);
                            let q = (px + 2 * py) % 4 == 0;
                            if mean < 0.375 {
                                q
                            } else if mean < 0.625 {
                                (px + py) % 2 == 0
                            } else {
                                !q
                            }
                        };
                        let covered = (0..w * h).filter(|k| shade(k % w, k / w)).count() as f64
                            / (w * h) as f64;
                        let contrast = 0.65f64
                            .min(mean / covered)
                            .min((1. - mean) / (1. - covered));
                        let paper = 12. + 232. * (mean - contrast * covered);
                        paint(img, rect, |x, y, p| {
                            gray(
                                p,
                                if shade(x, y) {
                                    paper + 232. * contrast
                                } else {
                                    paper
                                },
                            )
                        })
                    }
                }
                _ => {
                    for y in 0..2 {
                        let area = tile(0, y, 1, 2);
                        if let Some((c, _)) = cell(img, area) {
                            let n = nearest(&EGA, c);
                            paint(img, area, |_, _, p| write(p, n))
                        }
                    }
                }
            }
        }
    }
}
fn crt(img: &mut RgbaImage, s: u32, persistence: f64) {
    let w = img.width().div_ceil(s);
    let h = img.height().div_ceil(s);
    let mut grid = vec![];
    for y in 0..h {
        for x in 0..w {
            grid.push(
                cell(img, [x * s, y * s, s, s])
                    .map_or([0.; 3], |(c, _)| c.map(|v| v as f32 as f64)),
            )
        }
    }
    let mut glow = grid.clone();
    for y in 0..h {
        for x in 0..w {
            let i = (y * w + x) as usize;
            let at = |x, y| grid[(y * w + x) as usize];
            for c in 0..3 {
                glow[i][c] = (0.9 * grid[i][c]
                    + 0.025
                        * (at(x.saturating_sub(1), y)[c]
                            + at((x + 1).min(w - 1), y)[c]
                            + at(x, y.saturating_sub(1))[c]
                            + at(x, (y + 1).min(h - 1))[c])) as f32
                    as f64
            }
        }
    }
    let decay = 0.5f64.powf(1. / (s as f64 * (1. + 4. * persistence)));
    for y in 0..img.height() {
        let mut trail = [0.; 3];
        let scan = if y % s == s - 1 { 0.58 } else { 1. };
        for x in 0..img.width() {
            let p = &mut img[(x, y)];
            for c in 0..3 {
                let v = glow[(y / s * w + x / s) as usize][c];
                let after = trail[c] * decay;
                trail[c] = after.max(v * v / 255.);
                if p[3] > 0 {
                    p[c] = byte(
                        (v + 0.65 * persistence * (after - v).max(0.))
                            * scan
                            * if c as u32 == x % s * 3 / s { 1. } else { 0.7 },
                    )
                }
            }
        }
    }
}
fn cga(c: Color, t: f64) -> u32 {
    let [r, g, b] = c;
    let l = lum(c);
    let peak = r.max(g).max(b);
    let a = 1.35 * (peak - r) / 170.;
    let b = 1.35 * (peak - g) / 170.;
    let light = a * lum([85., 255., 255.]) + b * lum([255., 85., 255.]);
    let dark = (a + b) * 255. - light;
    let k = if light > 0. {
        1f64.min(l / light).min((255. - l) / dark)
    } else {
        0.
    };
    let white = (l - k * light) / 255.;
    if t < white {
        0xffffff
    } else if t < white + k * a {
        0x55ffff
    } else if t < white + k * (a + b) {
        0xff55ff
    } else {
        0
    }
}
fn teletext(grid: &mut RgbaImage) {
    let palette = [
        0x06080f, 0x203cce, 0xf22e2d, 0xe741c7, 0x43d664, 0x22daf3, 0xffe032, 0xf9f6ef,
    ];
    let luma = |[r, g, b]: Color| 0.299 * r + 0.587 * g + 0.114 * b;
    let vector = |c: Color, l: f64| [c[0], c[1], c[2], 2. * l];
    let colors = palette.map(|n| vector(unpack(n), luma(unpack(n))));
    let sub = |a: [f64; 4], b: [f64; 4]| -> [f64; 4] { std::array::from_fn(|i| a[i] - b[i]) };
    let dot = |a: [f64; 4], b: [f64; 4]| (0..4).map(|i| a[i] * b[i]).sum::<f64>();
    for top in (0..grid.height()).step_by(3) {
        for left in (0..grid.width()).step_by(2) {
            let mut samples = vec![];
            let mut max = 0f64;
            for y in top..(top + 3).min(grid.height()) {
                for x in left..(left + 2).min(grid.width()) {
                    let p = grid[(x, y)];
                    if p[3] == 0 {
                        continue;
                    }
                    let c = rgb(&p);
                    let [r, g, b] = c;
                    let l = luma(c);
                    let chroma = r.max(g).max(b) - r.min(g).min(b);
                    max = max.max(chroma);
                    let t = ((7 * x + 11 * y) % 16) as f64;
                    let threshold =
                        0.5 + (1. - 0.23 * (chroma / 40.).min(1.)) * ((t + 0.5) / 16. - 0.5);
                    samples.push((
                        (x, y),
                        p[3] as f64,
                        vector(c.map(|v| (l + 1.75 * (v - l)).clamp(0., 255.)), l),
                        threshold,
                    ))
                }
            }
            if max < 8. {
                for (pos, _, v, t) in samples {
                    write(&mut grid[pos], palette[if v[3] > 510. * t { 7 } else { 0 }])
                }
                continue;
            }
            let mut best = f64::INFINITY;
            let mut choice = [0; 6];
            for i in 0..8 {
                for j in i + 1..8 {
                    if i != 0 && j != 7 && !matches!(i ^ j, 1 | 2 | 4) {
                        continue;
                    }
                    let d = sub(colors[j], colors[i]);
                    let norm = dot(d, d);
                    let mut error = 0.;
                    let mut pattern = [0; 6];
                    for (k, &(_, a, c, t)) in samples.iter().enumerate() {
                        let v = sub(c, colors[i]);
                        let dist = dot(v, v);
                        let proj = dot(v, d);
                        let f = (proj / norm).clamp(0., 1.);
                        pattern[k] = palette[if f > t { j } else { i }];
                        let mixed = dist + f * (f * norm - 2. * proj);
                        let solid = if f > t { dist + norm - 2. * proj } else { dist };
                        error += a * (0.91 * mixed + 0.09 * solid)
                    }
                    if error < best {
                        best = error;
                        choice = pattern
                    }
                }
            }
            for (k, (pos, _, _, _)) in samples.into_iter().enumerate() {
                write(&mut grid[pos], choice[k])
            }
        }
    }
}
pub fn screen(img: &mut RgbaImage, mode: usize, persistence: f64, scale: f64) {
    let (w, h) = img.dimensions();
    if mode == 6 {
        return crt(
            img,
            w.div_ceil(480).max(h.div_ceil(360)).max(3),
            persistence,
        );
    }
    if mode == 4 {
        let s = w
            .div_ceil(640)
            .max(h.div_ceil(350))
            .max((2. * scale).round() as u32);
        for y in (0..h).step_by(s as usize) {
            for x in (0..w).step_by(s as usize) {
                let area = [x, y, s, s];
                if let Some((c, _)) = cell(img, area) {
                    let n = nearest(&EGA, c);
                    paint(img, area, |_, _, p| write(p, n))
                }
            }
        }
        return;
    }
    let (cols, rows, aspect) = match mode {
        1 => (512., 342., 1.),
        2 => (160., 144., 1.),
        3 => (320., 200., 1.),
        5 => (80., 75., 0.8),
        _ => (800., 600., 1.),
    };
    let step = 1f64.max(w as f64 / cols).max(h as f64 / (rows * aspect));
    let gw = (w as f64 / step).round().max(1.) as u32;
    let gh = ((h as f64 / (step * aspect)).round().max(1.) as u32).min(h);
    let (dx, dy) = (w as f64 / gw as f64, h as f64 / gh as f64);
    let area = |x: u32, y: u32| {
        let l = (x as f64 * dx).round() as u32;
        let t = (y as f64 * dy).round() as u32;
        [
            l,
            t,
            ((x + 1) as f64 * dx).round() as u32 - l,
            ((y + 1) as f64 * dy).round() as u32 - t,
        ]
    };
    let mut grid = RgbaImage::from_fn(gw, gh, |x, y| {
        if let Some(([r, g, b], a)) = cell(img, area(x, y)) {
            Rgba([byte(r), byte(g), byte(b), a.round().max(1.) as u8])
        } else {
            Rgba([0; 4])
        }
    });
    if mode != 7 {
        let tones: Vec<_> = grid
            .pixels()
            .map(|p| if p[3] > 0 { lum(rgb(p)) as f32 } else { -1. })
            .collect();
        for (i, p) in grid.pixels_mut().enumerate() {
            let shift = if mode == 5 { 1.2 } else { 0.9 } * detail(&tones, gw, i);
            for c in 0..3 {
                p[c] = byte(p[c] as f64 + shift)
            }
            if mode == 1 {
                gray(p, 128. + 0.8 * (lum(rgb(p)) - 128.))
            }
        }
    }
    if mode == 1 {
        dither(
            &mut grid,
            &Dither {
                enabled: true,
                method: 2,
                palette: 1,
                ..Default::default()
            },
            1.,
        )
    } else if mode == 5 {
        teletext(&mut grid)
    } else {
        let palette: &[u32] = if mode == 2 {
            &[0x112922, 0x3f603a, 0x92b24d, 0xdaeb98]
        } else {
            &[
                0x2b2a28, 0x474542, 0x62615c, 0x7e7c76, 0x999891, 0xb5b3ab, 0xd0cfc5, 0xeceadf,
            ]
        };
        for (x, y, p) in grid.enumerate_pixels_mut() {
            let t = threshold(x, y, mode == 7);
            let n = if mode == 3 {
                cga(rgb(p), t)
            } else {
                palette[(lum(rgb(p)) * (palette.len() - 1) as f64 / 255. + 1. - t) as usize]
            };
            write(p, n)
        }
    }
    let gap = if mode == 5 {
        (dx.min(dy) / 12.).round() as u32
    } else {
        0
    };
    for (x, y, q) in grid.enumerate_pixels() {
        let a = area(x, y);
        paint(img, a, |i, j, p| {
            if i + gap >= a[2] || j + gap >= a[3] {
                write(p, 0x06080f)
            } else {
                p.0[..3].copy_from_slice(&q.0[..3])
            }
        })
    }
}
