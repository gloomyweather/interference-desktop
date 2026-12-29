use crate::{display, model::*, tone::*};
use image::{Rgba, RgbaImage};
use rayon::prelude::*;
pub type Color = [f64; 3];
pub const EGA: [u32; 16] = [
    0, 0xaa, 0xaa00, 0xaaaa, 0xaa0000, 0xaa00aa, 0xaa5500, 0xaaaaaa, 0x555555, 0x5555ff, 0x55ff55,
    0x55ffff, 0xff5555, 0xff55ff, 0xffff55, 0xffffff,
];
pub fn unpack(n: u32) -> Color {
    [(n >> 16) as f64, ((n >> 8) & 255) as f64, (n & 255) as f64]
}
pub fn lum([r, g, b]: Color) -> f64 {
    r + 0.7152 * (g - r) + 0.0722 * (b - r)
}
pub fn write(p: &mut Rgba<u8>, n: u32) {
    p.0[..3].copy_from_slice(&n.to_be_bytes()[1..])
}
pub fn nearest(palette: &[u32], c: Color) -> u32 {
    let mut best = f64::INFINITY;
    let mut result = 0;
    for &n in palette {
        let [r, g, b] = unpack(n);
        let d = (r - c[0]).powi(2) + (g - c[1]).powi(2) + (b - c[2]).powi(2);
        if d < best {
            best = d;
            result = n
        }
    }
    result
}
pub fn threshold(x: u32, y: u32, blue: bool) -> f64 {
    if blue {
        (include_bytes!("../assets/noise.bin")[((y & 127) * 128 + (x & 127)) as usize] as f64 + 0.5)
            / 256.
    } else {
        ([0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5][((y & 3) * 4 + (x & 3)) as usize]
            as f64
            + 0.5)
            / 16.
    }
}
pub fn cell(img: &RgbaImage, [x, y, w, h]: Crop) -> Option<(Color, f64)> {
    let (r, b) = ((x + w).min(img.width()), (y + h).min(img.height()));
    let mut sum = [0.; 3];
    let mut a = 0.;
    for j in y..b {
        for i in x..r {
            let p = img[(i, j)];
            let k = p[3] as f64;
            a += k;
            for c in 0..3 {
                sum[c] += p[c] as f64 * k
            }
        }
    }
    if a > 0. {
        Some((sum.map(|n| n / a), a / ((r - x) * (b - y)) as f64))
    } else {
        None
    }
}
pub fn paint(img: &mut RgbaImage, [x, y, w, h]: Crop, mut f: impl FnMut(u32, u32, &mut Rgba<u8>)) {
    for j in y..(y + h).min(img.height()) {
        for i in x..(x + w).min(img.width()) {
            let p = &mut img[(i, j)];
            if p[3] != 0 {
                f(i - x, j - y, p)
            }
        }
    }
}
fn retro(c: Color, t: f64) -> u32 {
    let first = nearest(&EGA, c);
    if t >= 0.5 {
        return first;
    }
    let a = unpack(first);
    let (mut second, mut fraction, mut best) = (first, 0., 0.);
    for n in EGA {
        let b = unpack(n);
        let mut dot = 0.;
        let mut norm = 0.;
        for j in 0..3 {
            let d = b[j] - a[j];
            dot += d * (c[j] - a[j]);
            norm += d * d
        }
        if dot <= 0. {
            continue;
        }
        let k = dot / norm;
        let score = k * dot;
        if score > best + 1e-6 || score >= best - 1e-6 && k > fraction {
            second = n;
            fraction = k;
            best = score
        }
    }
    if t < fraction { second } else { first }
}
pub fn dither(img: &mut RgbaImage, d: &Dither, scale: f64) {
    if !d.enabled || d.intensity <= 0. {
        return;
    }
    let shades: &[u32] = match d.palette {
        0 => &[0, 0x555555, 0xaaaaaa, 0xffffff],
        1 => &[0, 0xffffff],
        _ => &[0x0f380f, 0x306230, 0x8bac0f, 0x9bbc0f],
    };
    let step = 255. / (shades.len() - 1) as f64;
    let size = (d.size * scale).round().max(1.) as u32;
    let diffuse = matches!(d.method, 1 | 2);
    if size == 1 && !diffuse {
        img.par_enumerate_pixels_mut().for_each(|(x, y, p)| {
            if p[3] == 0 {
                return;
            }
            let c = rgb(p);
            let t = threshold(x, y, d.method == 3);
            let color = if d.palette == 3 {
                retro(c, t)
            } else {
                shades[(lum(c) / step + 1. - t) as usize]
            };
            if d.intensity == 100. {
                write(p, color)
            } else {
                let target = unpack(color);
                for j in 0..3 {
                    p[j] = byte(c[j] + d.intensity / 100. * (target[j] - c[j]))
                }
            }
        });
        return;
    }
    let mut errors = vec![vec![[0f32; 3]; img.width().div_ceil(size) as usize + 4]; 3];
    let taps: &[(usize, usize, f64)] = if d.method == 1 {
        &[
            (0, 3, 7. / 16.),
            (1, 1, 3. / 16.),
            (1, 2, 5. / 16.),
            (1, 3, 1. / 16.),
        ]
    } else {
        &[
            (0, 3, 0.125),
            (0, 4, 0.125),
            (1, 1, 0.125),
            (1, 2, 0.125),
            (1, 3, 0.125),
            (2, 2, 0.125),
        ]
    };
    for y in 0..img.height().div_ceil(size) {
        for x in 0..img.width().div_ceil(size) {
            let area = [x * size, y * size, size, size];
            let sample = if size == 1 {
                let p = img[(x, y)];
                (p[3] != 0).then(|| (rgb(&p), p[3] as f64))
            } else {
                cell(img, area)
            };
            let Some((c, a)) = sample else {
                continue;
            };
            let t = if diffuse {
                0.5
            } else {
                threshold(x, y, d.method == 3)
            };
            let i = x as usize;
            let mut err = [0.; 3];
            let color = if d.palette == 3 {
                let v: Color =
                    std::array::from_fn(|j| (c[j] + errors[0][i + 2][j] as f64).clamp(0., 255.));
                let n = retro(v, t);
                let q = unpack(n);
                for j in 0..3 {
                    err[j] = v[j] - q[j]
                }
                n
            } else {
                let l = lum(c) + errors[0][i + 2][0] as f64;
                let j = ((l / step + 1. - t) as usize).min(shades.len() - 1);
                err[0] = l - j as f64 * step;
                shades[j]
            };
            if diffuse {
                for &(row, col, k) in taps {
                    let e = &mut errors[row][i + col];
                    for j in 0..if d.palette == 3 { 3 } else { 1 } {
                        e[j] = (e[j] as f64 + k * err[j] * (a / 255.)) as f32
                    }
                }
            }
            if size == 1 && d.intensity == 100. {
                write(&mut img[(x, y)], color);
                continue;
            }
            let target = unpack(color);
            paint(img, area, |_, _, p| {
                for j in 0..3 {
                    let v = p[j] as f64;
                    p[j] = byte(v + d.intensity / 100. * (target[j] - v))
                }
            })
        }
        if diffuse {
            errors.rotate_left(1);
            errors[2].fill([0.; 3])
        }
    }
}

fn bin(p: &Rgba<u8>) -> usize {
    ((p[0] as usize >> 3) << 10) | ((p[1] as usize >> 3) << 5) | (p[2] as usize >> 3)
}
fn pack([r, g, b]: [u8; 3]) -> u32 {
    u32::from_be_bytes([0, r, g, b])
}
fn quantize(img: &mut RgbaImage, l: &Lab) {
    if l.quantization == 2 {
        let colors: Vec<_> = l.colors.iter().copied().map(pack).collect();
        img.par_pixels_mut()
            .filter(|p| p[3] > 0)
            .for_each(|p| write(p, nearest(&colors, rgb(p))));
        return;
    }
    let mut bins = vec![([0.; 3], 0.); 32768];
    for p in img.pixels() {
        let (sum, a) = &mut bins[bin(p)];
        *a += p[3] as f64;
        for j in 0..3 {
            sum[j] += p[3] as f64 * p[j] as f64
        }
    }
    let mut indices = vec![];
    for (i, (c, a)) in bins.iter_mut().enumerate() {
        if *a > 0. {
            indices.push(i);
            *c = c.map(|v| v / *a)
        }
    }
    if indices.is_empty() {
        return;
    }
    let stats = |ids: Vec<usize>| {
        let mut weight = 0.;
        let mut low = [255f64; 3];
        let mut high = [0f64; 3];
        let mut sum = [0.; 3];
        for &i in &ids {
            let (c, a) = bins[i];
            weight += a;
            for j in 0..3 {
                low[j] = low[j].min(c[j]);
                high[j] = high[j].max(c[j]);
                sum[j] += a * c[j]
            }
        }
        let mut axis = 0;
        let mut spread = 0.;
        for j in 0..3 {
            if high[j] - low[j] > spread {
                axis = j;
                spread = high[j] - low[j]
            }
        }
        (
            ids,
            spread * spread * weight,
            weight,
            axis,
            pack(sum.map(|v| (v / weight).round() as u8)),
        )
    };
    let mut boxes = vec![stats(indices)];
    while boxes.len() < l.count as usize {
        let mut best = 0;
        for i in 1..boxes.len() {
            if boxes[i].1 > boxes[best].1 {
                best = i
            }
        }
        if boxes[best].1 == 0. {
            break;
        }
        let (mut ids, _, weight, axis, _) = boxes.remove(best);
        ids.sort_by(|&a, &b| bins[a].0[axis].total_cmp(&bins[b].0[axis]).then(a.cmp(&b)));
        let mut split = 0;
        let mut sum = 0.;
        while split < ids.len() - 1 && sum < weight / 2. {
            sum += bins[ids[split]].1;
            split += 1
        }
        let tail = ids.split_off(split);
        boxes.insert(best, stats(tail));
        boxes.insert(best, stats(ids));
    }
    let palette: Vec<_> = boxes.iter().map(|b| b.4).collect();
    let lookup: Vec<_> = bins.iter().map(|&(c, _)| nearest(&palette, c)).collect();
    img.par_pixels_mut()
        .filter(|p| p[3] > 0)
        .for_each(|p| write(p, lookup[bin(p)]))
}
fn random(i: u32, seed: u32) -> f64 {
    let mut v = (i + 1).wrapping_mul(0x9e3779b1).wrapping_add(seed);
    v = (v ^ (v >> 16)).wrapping_mul(0x85ebca6b);
    v = (v ^ (v >> 13)).wrapping_mul(0xc2b2ae35);
    (v ^ (v >> 16)) as f64 / 4294967296.
}
fn rank([r, g, b]: Color, key: usize) -> u32 {
    let high = r.max(g).max(b);
    let d = high - r.min(g).min(b);
    let value = if key == 0 {
        lum([r, g, b])
    } else if d == 0. {
        0.
    } else if key == 2 {
        255. * d / high
    } else {
        let sector = if high == r {
            (g - b) / d
        } else if high == g {
            2. + (b - r) / d
        } else {
            4. + (r - g) / d
        };
        sector.rem_euclid(6.) / 6. * 255.
    };
    (value * 10000.).round() as u32
}
fn lines(img: &mut RgbaImage, l: &Lab, sort: bool) {
    let rows = if sort { l.axis == 0 } else { l.direction < 2 };
    let (w, h) = img.dimensions();
    let (len, n) = if rows { (w, h) } else { (h, w) };
    if len < 2 {
        return;
    }
    let mut row = Vec::with_capacity(len as usize);
    for i in 0..n {
        let pos = |j| if rows { (j, i) } else { (i, j) };
        row.clear();
        row.extend((0..len).map(|j| img[pos(j)]));
        if sort {
            for run in row.split_mut(|p| p[3] == 0 || lum(rgb(p)) < l.threshold / 100. * 255.) {
                if run.len() > 1 {
                    run.sort_by_cached_key(|p| rank(rgb(p), l.key))
                }
            }
        } else {
            let k = ((1. + (random(i, l.seed as u32) * (len / 2) as f64).floor()) * l.intensity
                / 100.)
                .round() as usize;
            if l.direction.is_multiple_of(2) {
                row.rotate_right(k)
            } else {
                row.rotate_left(k)
            }
        }
        for j in 0..len {
            img[pos(j)] = row[j as usize]
        }
    }
}
pub fn apply(img: &mut RgbaImage, l: &Lab, scale: f64, full: Size) {
    if l.sorting {
        lines(img, l, true)
    }
    if l.quantization != 0 {
        quantize(img, l)
    }
    if l.mosh && l.amount > 0. {
        let k = l.amount / 100.;
        let block = (l.block * scale).round().max(1.) as u32;
        let spread = (block as f64 * (0.25 + 2. * k)).round().max(1.);
        let hold = (block as f64 * (0.15 + 0.65 * k)).round().max(2.) as u32;
        let src = img.clone();
        let w = src.width();
        img.par_enumerate_pixels_mut().for_each(|(x, y, p)| {
            let i = y / block * w.div_ceil(block) + x / block;
            if p[3] == 0 || random(i, 71) >= 0.3 + 0.65 * k {
                return;
            }
            let shift = ((random(i, 313) * 2. - 1.) * spread + 0.5).floor();
            let q = src[(
                (x as f64 + shift).clamp(0., (w - 1) as f64) as u32,
                y - y % block % hold,
            )];
            for j in 0..3 {
                let v = p[j] as f64;
                p[j] = byte(v + k * q[3] as f64 / 255. * (q[j] as f64 - v))
            }
        })
    }
    if l.permutation && l.intensity > 0. {
        lines(img, l, false)
    }
    if l.character != 0 {
        display::characters(img, l.character, l.cell_size(full) * scale)
    }
    if l.display != 0 {
        display::screen(img, l.display, l.persistence / 100., scale)
    }
}
