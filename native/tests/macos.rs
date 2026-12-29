// The same raw synthetic gradient is passed to the TypeScript tone function.
// Avoid an 8-bit premultiply/unpremultiply round trip through browser Canvas.
use image::{ImageDecoder, ImageReader, Rgba, RgbaImage};
use sha2::{Digest, Sha256};
use std::path::PathBuf;

fn gradient() -> RgbaImage {
    RgbaImage::from_fn(816, 544, |x, y| {
        Rgba([
            (x * 128 / 816) as u8,
            (y * 128 / 544) as u8,
            96,
            if x < 714 { 255 } else { 115 },
        ])
    })
}

#[test]
#[ignore = "generate a synthetic image in a fresh test directory"]
fn prepare_gradient() -> anyhow::Result<()> {
    let dir = PathBuf::from(std::env::var("INTERFERENCE_PAIRS")?);
    std::fs::create_dir(&dir)?;
    gradient().save(dir.join("sample one.png"))?;
    std::fs::create_dir(dir.join("out"))?;
    Ok(())
}

#[test]
#[ignore = "requires +1 EV exports from the packaged application"]
fn decoded_desktop_exports() -> anyhow::Result<()> {
    let dir = PathBuf::from(std::env::var("INTERFERENCE_PAIRS")?);
    assert_eq!(
        image::open(dir.join("sample one.png"))?.into_rgba8(),
        gradient()
    );
    let decode = |ext: &str| -> anyhow::Result<RgbaImage> {
        let path = dir.join(format!("out/sample one-edited.{ext}"));
        let mut decoder = ImageReader::open(&path)?.into_decoder()?;
        assert_eq!(decoder.dimensions(), (816, 544));
        assert_eq!(
            decoder.icc_profile()?.as_deref(),
            Some(include_bytes!("../assets/srgb.icc").as_slice())
        );
        Ok(image::open(path)?.into_rgba8())
    };
    let png = decode("png")?;
    // compileAdjustments({...neutralAdjustments, exposure:1})(data,data)
    assert_eq!(
        format!("{:x}", Sha256::digest(png.as_raw())),
        "8285b18f878605405b4bfd62960bfe22073e74b9a7793a9ea6045549eaea4bb7"
    );
    let jpeg = decode("jpg")?;
    let mut error = 0.;
    for (p, j) in png.pixels().zip(jpeg.pixels()) {
        let alpha = f64::from(p[3]) / 255.;
        for c in 0..3 {
            let expected = f64::from(p[c]) * alpha + 255. * (1. - alpha);
            error += (expected - f64::from(j[c])).abs();
        }
    }
    let mean = error / (816. * 544. * 3.);
    println!("JPEG mean absolute error: {mean:.3}");
    assert!(mean < 3.);
    Ok(())
}
