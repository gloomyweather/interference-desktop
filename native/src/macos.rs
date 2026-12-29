// AppKit sends the initial open-documents event before eframe creates the window.
// Keep the request until the first frame, then wake the event loop for later opens.
use eframe::egui::{Context, Event, Key, Modifiers, RawInput};
use std::{
    cell::RefCell,
    ffi::{CStr, OsStr, c_char},
    os::unix::ffi::OsStrExt,
    path::PathBuf,
};

pub enum Action {
    Open(PathBuf),
    Command(char),
}
thread_local! {
    static QUEUE: RefCell<Vec<Action>> = const { RefCell::new(Vec::new()) };
    static CONTEXT: RefCell<Option<Context>> = const { RefCell::new(None) };
}
unsafe extern "C" {
    fn prepare_documents(callback: extern "C" fn(u8, *const c_char));
    fn install_menus();
}

extern "C" fn receive(key: u8, path: *const c_char) {
    let action = if path.is_null() {
        Action::Command(key as char)
    } else {
        // AppKit's fileSystemRepresentation is valid for this synchronous call.
        let bytes = unsafe { CStr::from_ptr(path) }.to_bytes();
        Action::Open(OsStr::from_bytes(bytes).into())
    };
    QUEUE.with_borrow_mut(|queue| queue.push(action));
    CONTEXT.with_borrow(|ctx| {
        if let Some(ctx) = ctx {
            ctx.request_repaint();
        }
    });
}

pub fn prepare() {
    // Called on the main thread before NSApplication finishes launching.
    unsafe { prepare_documents(receive) }
}
pub fn install(ctx: &Context) {
    CONTEXT.set(Some(ctx.clone()));
    // winit has installed its application menu by this point.
    unsafe { install_menus() }
}
pub fn pending() -> Vec<Action> {
    QUEUE.take()
}

pub fn command(key: char, input: &mut RawInput) {
    match key {
        'x' => input.events.push(Event::Cut),
        'c' => input.events.push(Event::Copy),
        'v' => {
            if let Ok(text) = arboard::Clipboard::new().and_then(|mut c| c.get_text()) {
                input.events.push(Event::Paste(text));
            }
        }
        _ => {
            let code = match key {
                'a' => Key::A,
                'z' | 'Z' => Key::Z,
                'o' => Key::O,
                'e' => Key::E,
                'S' => Key::S,
                _ => return,
            };
            for pressed in [true, false] {
                input.events.push(Event::Key {
                    key: code,
                    physical_key: Some(code),
                    pressed,
                    repeat: false,
                    modifiers: Modifiers {
                        mac_cmd: true,
                        command: true,
                        shift: key.is_uppercase(),
                        ..Default::default()
                    },
                });
            }
        }
    }
}

#[test]
fn menu_shortcuts_reach_egui_once() {
    for (command_key, key, shift) in [
        ('o', Key::O, false),
        ('e', Key::E, false),
        ('z', Key::Z, false),
        ('Z', Key::Z, true),
        ('S', Key::S, true),
        ('a', Key::A, false),
    ] {
        let mut input = RawInput::default();
        command(command_key, &mut input);
        let ctx = Context::default();
        let _ = ctx.run(input, |ctx| {
            ctx.input(|i| {
                assert_eq!(i.num_presses(key), 1);
                assert!(i.key_released(key));
                assert!(
                    matches!(i.events.first(), Some(Event::Key { modifiers, .. })
                    if modifiers.command && modifiers.mac_cmd && modifiers.shift == shift)
                );
            });
        });
    }
}
