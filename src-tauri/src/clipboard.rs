/// Reads the html flavor of the system clipboard, which the clipboard
/// plugin has no read API for.
#[cfg(target_os = "macos")]
pub fn read_clipboard_html() -> Option<String> {
    use objc2_app_kit::{NSPasteboard, NSPasteboardTypeHTML};
    unsafe {
        let pasteboard = NSPasteboard::generalPasteboard();
        let string = pasteboard.stringForType(NSPasteboardTypeHTML)?;
        Some(string.to_string())
    }
}

#[cfg(not(target_os = "macos"))]
pub fn read_clipboard_html() -> Option<String> {
    None
}
