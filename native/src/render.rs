use crate::{detail, lab, model::*, tone::*};
use image::{Rgba, RgbaImage, imageops};
use rayon::prelude::*;

pub struct Projection {
    center: Point,
    frame: Point,
    matrix: [f64; 4],
    dx: f64,
    dy: f64,
    scale: f64,
}
impl Projection {
    pub fn new(size: Size, g: &Geometry) -> Self {
        let [w, h] = g.bounds(size).map(f64::from);
        let a = g.straighten.to_radians();
        let (px, py) = (g.horizontal * 0.004, g.vertical * 0.004);
        let scale = a.cos() + a.sin().abs() * (w / h).max(h / w) + px.abs() + py.abs();
        let (sin, cos) = (a + g.turns as f64 * std::f64::consts::FRAC_PI_2).sin_cos();
        let sign = if g.mirror { -1. } else { 1. };
        Self {
            center: size.map(|x| x as f64 / 2.),
            frame: [w / 2., h / 2.],
            matrix: [sign * cos, sign * sin, -sin, cos],
            dx: 2. * px / w,
            dy: 2. * py / h,
            scale,
        }
    }
    pub fn source(&self, [u, v]: Point) -> Point {
        let (x, y) = (u - self.frame[0], v - self.frame[1]);
        let f = 1. / (self.scale + self.dx * x + self.dy * y);
        let [a, b, c, d] = self.matrix;
        [
            self.center[0] + (a * x + b * y) * f,
            self.center[1] + (c * x + d * y) * f,
        ]
    }
    pub fn frame(&self, [u, v]: Point) -> Point {
        let (x, y) = (u - self.center[0], v - self.center[1]);
        let [a, b, c, d] = self.matrix;
        let (i, j) = (a * x + c * y, b * x + d * y);
        let f = self.scale / (1. - self.dx * i - self.dy * j);
        [self.frame[0] + i * f, self.frame[1] + j * f]
    }
}
pub fn sample(img: &RgbaImage, x: f64, y: f64) -> [f64; 4] {
    let (w, h) = (img.width() - 1, img.height() - 1);
    let (x, y) = (x.clamp(0., w as f64), y.clamp(0., h as f64));
    let (i, j) = (x as u32, y as u32);
    let (r, b) = ((i + 1).min(w), (j + 1).min(h));
    let (u, v) = (x.fract(), y.fract());
    let mut out = [0.; 4];
    for (pos, k) in [
        ((i, j), (1. - u) * (1. - v)),
        ((r, j), u * (1. - v)),
        ((i, b), (1. - u) * v),
        ((r, b), u * v),
    ] {
        let p = img[pos];
        let a = k * p[3] as f64;
        out[3] += a;
        for c in 0..3 {
            out[c] += a * p[c] as f64
        }
    }
    if out[3] > 0. {
        for c in 0..3 {
            out[c] /= out[3]
        }
    }
    out
}
pub fn resize(img: &RgbaImage, [w, h]: Size) -> RgbaImage {
    if img.dimensions() == (w, h) {
        return img.clone();
    }
    // The SIMD backend normally does the vertical pass first. Shrink the
    // horizontal axis first when unlocked dimensions would inflate scratch space.
    if w < img.width() && h > img.height() {
        return resize(&resize(img, [w, img.height()]), [w, h]);
    }
    use fast_image_resize::{
        FilterType, PixelType, ResizeAlg, ResizeOptions, Resizer,
        images::{Image, ImageRef},
    };
    let kind = PixelType::U8x4;
    let input =
        ImageRef::new(img.width(), img.height(), img.as_raw(), kind).expect("RGBA source layout");
    let mut output = Image::new(w, h, kind);
    let alpha = img.par_pixels().any(|p| p[3] < 255);
    let options = ResizeOptions::new()
        .resize_alg(ResizeAlg::Convolution(FilterType::Bilinear))
        .use_alpha(alpha);
    Resizer::new()
        .resize(&input, &mut output, &options)
        .expect("matching RGBA buffers");
    RgbaImage::from_raw(w, h, output.into_vec()).expect("RGBA output layout")
}
pub fn size(img: &RgbaImage) -> Size {
    [img.width(), img.height()]
}
pub fn fit([w, h]: Size, limit: u32) -> Size {
    let k = (limit as f64 / w.max(h) as f64).min(1.);
    [w, h].map(|n| (n as f64 * k).round().max(1.) as u32)
}
// Round each edge separately on the actual raster, including rotated and
// one-pixel crops. Use the same coordinates for processing and the histogram.
pub fn scaled_crop([x, y, a, b]: Crop, [w, h]: Size, [tw, th]: Size) -> Crop {
    let edge =
        |n: u32, full: u32, target: u32| (n as f64 * target as f64 / full as f64).round() as u32;
    let left = edge(x, w, tw).min(tw - 1);
    let top = edge(y, h, th).min(th - 1);
    [
        left,
        top,
        (edge(x + a, w, tw) - left).max(1),
        (edge(y + b, h, th) - top).max(1),
    ]
}
pub fn render(original: &RgbaImage, e: &Edits, full: Size, cropping: bool) -> RgbaImage {
    let g = &e.geo;
    let src = size(original);
    let [w, h] = g.bounds(src);
    let scale = src[0].max(src[1]) as f64 / full[0].max(full[1]) as f64;
    let map = Projection::new(full, g);
    let mut img = if g.turns == 0
        && !g.mirror
        && g.straighten == 0.
        && g.horizontal == 0.
        && g.vertical == 0.
    {
        original.clone()
    } else {
        let mut img = RgbaImage::new(w, h);
        let small = Projection::new(src, g);
        img.par_enumerate_pixels_mut().for_each(|(x, y, p)| {
            let [u, v] = small.source([x as f64 + 0.5, y as f64 + 0.5]);
            *p = Rgba(sample(original, u - 0.5, v - 0.5).map(byte));
        });
        img
    };
    if !e.masks.is_empty() {
        detail::local(&mut img, original, &map, scale, &e.masks)
    }
    apply(&mut img, &e.tone);
    let [x, y, a, b] = scaled_crop(g.frame(full), g.bounds(full), [w, h]);
    detail::effects(&mut img, &e.tone, scale, [x, y, a, b]);
    let finish = |pixels: &mut RgbaImage| {
        lab::dither(pixels, &e.tone.dither, scale);
        lab::apply(pixels, &e.lab, scale, g.size(full));
    };
    if a < w || b < h {
        if cropping && !e.tone.dither.enabled && e.lab == Lab::default() {
            return img;
        }
        let mut region = imageops::crop_imm(&img, x, y, a, b).to_image();
        finish(&mut region);
        if !cropping {
            return region;
        }
        imageops::replace(&mut img, &region, x.into(), y.into());
    } else {
        finish(&mut img)
    }
    img
}
pub fn histogram(img: &RgbaImage) -> [f32; 256] {
    selection_histogram(img, [0, 0, img.width(), img.height()])
}
pub fn selection_histogram(img: &RgbaImage, [x, y, w, h]: Crop) -> [f32; 256] {
    let stride = img.width() as usize * 4;
    let left = x as usize * 4;
    let right = (x + w) as usize * 4;
    let bins = img.as_raw()[y as usize * stride..(y + h) as usize * stride]
        .par_chunks(stride)
        .fold(
            || [0u64; 256],
            |mut local, row| {
                for p in row[left..right].as_chunks::<4>().0 {
                    let l = light([p[0] as f64, p[1] as f64, p[2] as f64]);
                    local[(l + 0.5) as usize] += p[3] as u64
                }
                local
            },
        )
        .reduce(
            || [0u64; 256],
            |mut a, b| {
                for i in 0..256 {
                    a[i] += b[i]
                }
                a
            },
        );
    let peak = *bins.iter().max().unwrap();
    bins.map(|b| b as f32 / peak.max(1) as f32)
}
