//! SF Symbols, drawn by macOS on request. Other systems have none.

use crate::error::{AppError, AppResult};
use std::collections::HashMap;

/// Point size the symbols are drawn at; the UI scales them down as masks.
#[cfg(target_os = "macos")]
const POINT_SIZE: f64 = 64.0;
/// Square canvas around the symbol, so all of them share one optical size.
#[cfg(target_os = "macos")]
const CANVAS: f64 = 80.0;

/// Render each named symbol as a PNG data URL, keyed by name.
#[cfg(target_os = "macos")]
pub fn render(names: Vec<String>) -> AppResult<HashMap<String, String>> {
    use base64::{engine::general_purpose::STANDARD, Engine};
    names
        .into_iter()
        .map(|name| {
            let png = draw(&name).ok_or_else(|| AppError::Io(format!("system symbol {name}")))?;
            let url = format!("data:image/png;base64,{}", STANDARD.encode(png));
            Ok((name, url))
        })
        .collect()
}

#[cfg(not(target_os = "macos"))]
pub fn render(_names: Vec<String>) -> AppResult<HashMap<String, String>> {
    Err(AppError::Io("system symbols need macOS".into()))
}

#[cfg(target_os = "macos")]
fn draw(name: &str) -> Option<Vec<u8>> {
    use objc2::AnyThread;
    use objc2_app_kit::{
        NSBitmapImageFileType, NSBitmapImageRep, NSCompositingOperation, NSDeviceRGBColorSpace,
        NSFontWeightRegular, NSGraphicsContext, NSImage, NSImageSymbolConfiguration,
    };
    use objc2_foundation::{NSDictionary, NSPoint, NSRect, NSSize, NSString};

    let image = NSImage::imageWithSystemSymbolName_accessibilityDescription(
        &NSString::from_str(name),
        None,
    )?;
    let weight = unsafe { NSFontWeightRegular };
    let config = NSImageSymbolConfiguration::configurationWithPointSize_weight(POINT_SIZE, weight);
    let image = image.imageWithSymbolConfiguration(&config)?;

    let size = image.size();
    let scale = (CANVAS / size.width.max(size.height)).min(1.0);
    let (width, height) = (size.width * scale, size.height * scale);
    let target = NSRect::new(
        NSPoint::new((CANVAS - width) / 2.0, (CANVAS - height) / 2.0),
        NSSize::new(width, height),
    );

    // SAFETY: null planes ask AppKit to allocate a buffer of the described size.
    let bitmap = unsafe {
        NSBitmapImageRep::initWithBitmapDataPlanes_pixelsWide_pixelsHigh_bitsPerSample_samplesPerPixel_hasAlpha_isPlanar_colorSpaceName_bytesPerRow_bitsPerPixel(
            NSBitmapImageRep::alloc(),
            std::ptr::null_mut(),
            CANVAS as isize,
            CANVAS as isize,
            8,
            4,
            true,
            false,
            NSDeviceRGBColorSpace,
            0,
            0,
        )
    }?;
    let context = NSGraphicsContext::graphicsContextWithBitmapImageRep(&bitmap)?;
    NSGraphicsContext::saveGraphicsState_class();
    NSGraphicsContext::setCurrentContext(Some(&context));
    image.drawInRect_fromRect_operation_fraction(
        target,
        NSRect::ZERO,
        NSCompositingOperation::SourceOver,
        1.0,
    );
    NSGraphicsContext::restoreGraphicsState_class();

    // SAFETY: an empty property dictionary is valid for PNG.
    let png = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }?;
    Some(png.to_vec())
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    use super::*;

    #[test]
    fn every_symbol_the_ui_uses_exists() {
        let names: HashMap<String, String> =
            serde_json::from_str(include_str!("../../src/lib/symbols.json")).unwrap();
        let count = names.len();
        let images = render(names.into_values().collect()).unwrap();
        assert_eq!(images.len(), count);
    }

    #[test]
    fn an_unknown_symbol_is_an_error() {
        assert!(render(vec!["not.a.symbol".into()]).is_err());
    }
}
