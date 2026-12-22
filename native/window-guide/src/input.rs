// Watch for interruption only. Never store or forward the user's keystrokes.
// DeskDive's input.rs informed the event tagging and partial-pair handling.
use super::*;
use windows_sys::Win32::{System::LibraryLoader::GetModuleHandleW, UI::Input::KeyboardAndMouse::*};

const TAG: usize = 0x4a525649;
thread_local! {
    static PAUSED: Cell<bool> = const { Cell::new(false) };
    static STOP: Cell<bool> = const { Cell::new(false) };
}
unsafe extern "system" fn mouse_hook(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 && !PAUSED.get() {
        let event = &*(lp as *const MSLLHOOKSTRUCT);
        if event.flags & LLMHF_INJECTED == 0 || event.dwExtraInfo != TAG {
            STOP.set(true);
        }
    }
    CallNextHookEx(null_mut(), code, wp, lp)
}
unsafe extern "system" fn key_hook(code: i32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        let event = &*(lp as *const KBDLLHOOKSTRUCT);
        if event.vkCode == u32::from(VK_ESCAPE)
            || event.flags & LLKHF_INJECTED == 0
            || event.dwExtraInfo != TAG
        {
            STOP.set(true);
        }
    }
    CallNextHookEx(null_mut(), code, wp, lp)
}

pub struct Guard([HHOOK; 2]);
impl Drop for Guard {
    fn drop(&mut self) {
        for &hook in &self.0 {
            if !hook.is_null() {
                unsafe {
                    UnhookWindowsHookEx(hook);
                }
            }
        }
    }
}
pub unsafe fn watch() -> Result<Guard, &'static str> {
    let module = GetModuleHandleW(std::ptr::null());
    let hooks = Guard([
        SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), module, 0),
        SetWindowsHookExW(WH_KEYBOARD_LL, Some(key_hook), module, 0),
    ]);
    if hooks.0.iter().any(|h| h.is_null()) {
        return Err("watch");
    }
    Ok(hooks)
}
pub fn pause(value: bool) {
    PAUSED.set(value);
}
pub fn check() -> ResultGuide {
    if STOP.get() {
        Err("stopped")
    } else {
        Ok(())
    }
}
fn mouse(flags: u32, x: i32, y: i32, data: i32) -> INPUT {
    let mut input = INPUT::default();
    input.r#type = INPUT_MOUSE;
    input.Anonymous.mi = MOUSEINPUT {
        dx: x,
        dy: y,
        mouseData: data as u32,
        dwFlags: flags,
        time: 0,
        dwExtraInfo: TAG,
    };
    input
}
fn key(vk: u16, flags: u32) -> INPUT {
    let mut input = INPUT::default();
    input.r#type = INPUT_KEYBOARD;
    input.Anonymous.ki = KEYBDINPUT {
        wVk: vk,
        wScan: 0,
        dwFlags: flags,
        time: 0,
        dwExtraInfo: TAG,
    };
    input
}
fn named_key(name: &str) -> Option<u16> {
    Some(match name {
        "Tab" => VK_TAB,
        "Space" => VK_SPACE,
        "Enter" => VK_RETURN,
        "Delete" => VK_DELETE,
        "Backspace" => VK_BACK,
        "Home" => VK_HOME,
        "End" => VK_END,
        "PageUp" => VK_PRIOR,
        "PageDown" => VK_NEXT,
        "Up" => VK_UP,
        "Down" => VK_DOWN,
        "Left" => VK_LEFT,
        "Right" => VK_RIGHT,
        _ => return None,
    })
}
fn absolute(pixel: i32, origin: i32, span: i32) -> Result<i32, &'static str> {
    let offset = i64::from(pixel) - i64::from(origin);
    if !(0..i64::from(span)).contains(&offset) {
        return Err("covered");
    }
    Ok(((offset * 65536 + 32768) / i64::from(span)) as i32)
}
unsafe fn send(events: &[INPUT]) -> ResultGuide {
    check()?;
    if PAUSED.get()
        || [
            VK_SHIFT, VK_CONTROL, VK_MENU, VK_LWIN, VK_RWIN, VK_LBUTTON, VK_RBUTTON, VK_ESCAPE,
        ]
        .iter()
        .any(|&k| GetAsyncKeyState(i32::from(k)) < 0)
    {
        return Err("stopped");
    }
    let size = size_of::<INPUT>() as i32;
    let n = SendInput(events.len() as u32, events.as_ptr(), size) as usize;
    if n != events.len() {
        // The only two-event batches are down/up pairs. Never repeat a press.
        if n == 1 && events.len() == 2 {
            SendInput(1, &events[1], size);
        }
        return Err("dispatch");
    }
    Ok(())
}
pub unsafe fn dispatch(
    choice: &Choice,
    frame: &Frame,
    point: [i32; 2],
    action: &str,
    key_name: Option<&str>,
) -> ResultGuide {
    let h = choice.hwnd as HWND;
    let guard = || -> ResultGuide {
        if !valid(choice, frame) || !super::actions::owns(h, point) {
            return Err("changed");
        }
        check()
    };
    guard()?;
    if action == "key" {
        let vk = named_key(key_name.ok_or("input")?).ok_or("input")?;
        let flags = if (VK_PRIOR..=VK_DOWN).contains(&vk) || vk == VK_DELETE {
            KEYEVENTF_EXTENDEDKEY
        } else {
            0
        };
        return send(&[key(vk, flags), key(vk, flags | KEYEVENTF_KEYUP)]);
    }
    if !matches!(action, "click" | "up" | "down") {
        return Err("input");
    }
    let [x, y] = point;
    let dx = absolute(
        x,
        GetSystemMetrics(SM_XVIRTUALSCREEN),
        GetSystemMetrics(SM_CXVIRTUALSCREEN),
    )?;
    let dy = absolute(
        y,
        GetSystemMetrics(SM_YVIRTUALSCREEN),
        GetSystemMetrics(SM_CYVIRTUALSCREEN),
    )?;
    send(&[mouse(
        MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK | MOUSEEVENTF_MOVE,
        dx,
        dy,
        0,
    )])?;
    let mut cursor = POINT::default();
    guard()?;
    if GetCursorPos(&mut cursor) == 0 || [cursor.x, cursor.y] != point {
        return Err("changed");
    }
    match action {
        "click" => send(&[
            mouse(MOUSEEVENTF_LEFTDOWN, 0, 0, 0),
            mouse(MOUSEEVENTF_LEFTUP, 0, 0, 0),
        ]),
        _ => send(&[mouse(
            MOUSEEVENTF_WHEEL,
            0,
            0,
            if action == "up" { 120 } else { -120 },
        )]),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn virtual_screen_and_restricted_keys() {
        assert!(absolute(-1921, -1920, 3840).is_err());
        assert!(absolute(1920, -1920, 3840).is_err());
        assert_eq!(absolute(-1, -1920, 3840), Ok(32759));
        assert_eq!(named_key("Enter"), Some(VK_RETURN));
        assert_eq!(named_key("Escape"), None);
        assert_eq!(named_key("Ctrl+Enter"), None);
    }
}
