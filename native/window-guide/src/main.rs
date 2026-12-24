//! One process per enumeration or request. Input is confined to the bound UI task.
mod actions;
mod agent;
mod cursor;
mod input;
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    cell::{Cell, RefCell},
    io::{self, BufRead, Write},
    ptr::null_mut,
    sync::mpsc,
    thread,
    time::{Duration, Instant},
};
use windows_sys::Win32::{
    Foundation::*,
    Graphics::{Dwm::*, Gdi::*},
    Storage::Xps::PrintWindow,
    UI::{Accessibility::*, HiDpi::*, WindowsAndMessaging::*},
};

#[derive(Serialize, Deserialize, PartialEq, Debug, Clone)]
struct Choice {
    hwnd: usize,
    pid: u32,
    tid: u32,
    title: String,
}

unsafe fn identify(h: HWND) -> Option<Choice> {
    let mut pid = 0;
    let tid = GetWindowThreadProcessId(h, &mut pid);
    let mut cloaked = 0u32;
    if tid == 0
        || IsWindowVisible(h) == 0
        || IsIconic(h) != 0
        || GetAncestor(h, GA_ROOT) != h
        || h == GetDesktopWindow()
        || h == GetShellWindow()
        || DwmGetWindowAttribute(
            h,
            DWMWA_CLOAKED as u32,
            (&mut cloaked as *mut u32).cast(),
            4,
        ) != 0
        || cloaked != 0
    {
        return None;
    }
    let mut class = [0u16; 256];
    let len = GetClassNameW(h, class.as_mut_ptr(), 256);
    if len <= 0
        || matches!(
            String::from_utf16_lossy(&class[..len as usize]).as_str(),
            "Progman" | "WorkerW" | "Shell_TrayWnd" | "Shell_SecondaryTrayWnd"
        )
    {
        return None;
    }
    Some(Choice {
        hwnd: h as usize,
        pid,
        tid,
        title: window_title(h)?,
    })
}

unsafe fn window_title(h: HWND) -> Option<String> {
    let mut title = [0u16; 1024];
    let n = GetWindowTextW(h, title.as_mut_ptr(), 1024);
    (n > 0 && n < 1023).then(|| String::from_utf16_lossy(&title[..n as usize]))
}

unsafe extern "system" fn collect(h: HWND, param: LPARAM) -> i32 {
    if let Some(c) = identify(h) {
        (*(param as *mut Vec<Choice>)).push(c);
    }
    1
}

#[derive(Serialize, PartialEq, Copy, Clone)]
struct Frame {
    x: i32,
    y: i32,
    width: i32,
    height: i32,
    dpi: u32,
}

unsafe fn geometry(h: HWND) -> Option<Frame> {
    let mut r = RECT::default();
    let mut dpi = 0;
    let mut dy = 0;
    if GetWindowRect(h, &mut r) == 0
        || GetDpiForMonitor(
            MonitorFromWindow(h, MONITOR_DEFAULTTONULL),
            MDT_EFFECTIVE_DPI,
            &mut dpi,
            &mut dy,
        ) != 0
        || dpi == 0
    {
        return None;
    }
    let width = r.right.checked_sub(r.left)?;
    let height = r.bottom.checked_sub(r.top)?;
    if width < 32 || height < 32 || i64::from(width) * i64::from(height) > 12_000_000 {
        return None;
    }
    Some(Frame {
        x: r.left,
        y: r.top,
        width,
        height,
        dpi,
    })
}

fn encode(mut bgra: Vec<u8>, width: u32, height: u32) -> Option<String> {
    if bgra.as_chunks::<4>().0.iter().all(|p| p[..3] == bgra[..3]) {
        REASON.set("uniform_pixels");
        return None;
    }
    for p in bgra.as_chunks_mut::<4>().0 {
        p.swap(0, 2);
        p[3] = 255;
    }
    let mut bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut bytes, width, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_compression(png::Compression::Fast);
        encoder.write_header().ok()?.write_image_data(&bgra).ok()?;
    }
    if bytes.len() > 8_000_000 {
        REASON.set("png_too_large");
        return None;
    }
    Some(STANDARD.encode(bytes))
}

// PrintWindow renders the full HWND, including non-client borders, into our memory DC.
// GetWindowRect uses the matching outer origin, even for restored windows.
unsafe fn capture(h: HWND, f: &Frame) -> Option<String> {
    render(h, f, &[], |dc| PrintWindow(h, dc, PW_RENDERFULLCONTENT))
}

unsafe fn render(h: HWND, f: &Frame, masks: &[[i32; 4]], draw: impl FnOnce(HDC) -> i32) -> Option<String> {
    let mut affinity = 0;
    // The query can fail for ordinary, non-layered windows.
    let layered = GetWindowLongW(h, GWL_EXSTYLE) as u32 & WS_EX_LAYERED != 0;
    if (GetWindowDisplayAffinity(h, &mut affinity) == 0 && layered) || affinity != 0 {
        REASON.set("display_affinity");
        return None;
    }
    let mut info = BITMAPINFO::default();
    info.bmiHeader.biSize = size_of::<BITMAPINFOHEADER>() as u32;
    info.bmiHeader.biWidth = f.width;
    info.bmiHeader.biHeight = -f.height;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    let dc = CreateCompatibleDC(null_mut());
    if dc.is_null() {
        REASON.set("memory_dc");
        return None;
    }
    let mut pixels = null_mut();
    let bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut pixels, null_mut(), 0);
    let mut copy = None;
    if !bitmap.is_null() && !pixels.is_null() {
        let old = SelectObject(dc, bitmap);
        if !old.is_null() {
            let len = (f.width * f.height * 4) as usize;
            std::ptr::write_bytes(pixels.cast::<u8>(), 0, len);
            let ok = draw(dc);
            if ok == 0 {
                REASON.set("print_window");
            } else if GdiFlush() == 0 {
                REASON.set("gdi_flush");
            } else {
                copy = Some(std::slice::from_raw_parts(pixels.cast::<u8>(), len).to_vec());
            }
            SelectObject(dc, old);
        } else {
            REASON.set("select_bitmap");
        }
    } else {
        REASON.set("dib_section");
    }
    if !bitmap.is_null() {
        DeleteObject(bitmap);
    }
    DeleteDC(dc);
    let mut bytes = copy?;
    for &[l, t, r, b] in masks {
        let left = (l - f.x).clamp(0, f.width);
        let right = (r - f.x).clamp(left, f.width);
        for y in (t - f.y).max(0)..(b - f.y).min(f.height) {
            bytes[((y * f.width + left) * 4) as usize..((y * f.width + right) * 4) as usize]
                .fill(0);
        }
    }
    REASON.set("png_encode");
    let result = encode(bytes, f.width as u32, f.height as u32)?;
    REASON.set("");
    Some(result)
}

// Out-of-context callbacks run on the installing thread. Only retain event
// categories, never titles, handles, accessibility text or pixels.
thread_local! {
    static TARGET: Cell<usize> = const { Cell::new(0) };
    static TITLE: RefCell<String> = const { RefCell::new(String::new()) };
    static DUPLICATES: Cell<u32> = const { Cell::new(0) };
    static DIRTY: Cell<Option<(u32,i32,bool)>> = const { Cell::new(None) };
    static STAGE: Cell<&'static str> = const { Cell::new("selection") };
    static REASON: Cell<&'static str> = const { Cell::new("") };
}

fn invalidates(event: u32, same: bool, object: i32) -> bool {
    if event == EVENT_SYSTEM_FOREGROUND {
        return !same;
    }
    same && object != OBJID_CARET
        && object != OBJID_CURSOR
        && matches!(
            event,
            EVENT_OBJECT_CREATE
                | EVENT_OBJECT_DESTROY
                | EVENT_OBJECT_PARENTCHANGE
                | EVENT_OBJECT_STATECHANGE
                | EVENT_OBJECT_HOSTEDOBJECTSINVALIDATED
                | EVENT_OBJECT_SELECTIONADD
                | EVENT_OBJECT_SELECTIONREMOVE
                | EVENT_OBJECT_INVOKED
                | EVENT_OBJECT_CLOAKED
                | EVENT_OBJECT_SHOW
                | EVENT_OBJECT_HIDE
                | EVENT_OBJECT_REORDER
                | EVENT_OBJECT_FOCUS
                | EVENT_OBJECT_SELECTION
                | EVENT_OBJECT_SELECTIONWITHIN
                | EVENT_OBJECT_LOCATIONCHANGE
                | EVENT_OBJECT_NAMECHANGE
                | EVENT_OBJECT_VALUECHANGE
                | EVENT_OBJECT_CONTENTSCROLLED
                | EVENT_OBJECT_TEXTSELECTIONCHANGED
                | EVENT_OBJECT_LIVEREGIONCHANGED
                | EVENT_SYSTEM_SCROLLINGSTART
                | EVENT_SYSTEM_MOVESIZESTART
        )
}

fn repeated_caption(
    event: u32,
    root: bool,
    obj: i32,
    child: i32,
    read: impl FnOnce() -> Option<String>,
) -> bool {
    event == EVENT_OBJECT_NAMECHANGE
        && root
        && obj == OBJID_WINDOW
        && child == 0
        && read().is_some_and(|s| TITLE.with(|title| s == *title.borrow()))
}

unsafe extern "system" fn changed(
    _: HWINEVENTHOOK,
    event: u32,
    h: HWND,
    obj: i32,
    child: i32,
    _: u32,
    _: u32,
) {
    let target = TARGET.get() as HWND;
    // Notepad can re-announce its own caption during PrintWindow. An actual
    // caption change, failed read or accessible child rename still invalidates.
    if repeated_caption(event, h == target, obj, child, || window_title(h)) {
        DUPLICATES.set(DUPLICATES.get() + 1);
        return;
    }
    if DIRTY.get().is_none() && invalidates(event, h == target || IsChild(target, h) != 0, obj) {
        DIRTY.set(Some((event, obj, h == target)))
    }
}

fn unchanged(
    c: &Choice,
    f: &Frame,
    foreground: usize,
    current: Option<Choice>,
    rect: Option<Frame>,
    dirty: bool,
) -> bool {
    let reason = match (current, rect) {
        _ if dirty => "win_event",
        _ if foreground != c.hwnd => "foreground",
        (None, _) => "unavailable",
        (Some(ref now), _) if (now.hwnd, now.pid, now.tid) != (c.hwnd, c.pid, c.tid) => "identity",
        (Some(ref now), _) if now.title != c.title => "title",
        (_, None) => "geometry",
        (_, Some(r)) if r.dpi != f.dpi => "dpi",
        (_, Some(r)) if (r.x, r.y) != (f.x, f.y) => "position",
        (_, Some(r)) if (r.width, r.height) != (f.width, f.height) => "size",
        _ => return true,
    };
    REASON.set(reason);
    false
}

unsafe fn valid(c: &Choice, f: &Frame) -> bool {
    let h = c.hwnd as HWND;
    let mut msg = MSG::default();
    while PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) != 0 {
        TranslateMessage(&msg);
        DispatchMessageW(&msg);
    }
    unchanged(
        c,
        f,
        GetForegroundWindow() as usize,
        identify(h),
        geometry(h),
        DIRTY.get().is_some(),
    )
}

type ResultGuide = Result<(), &'static str>;
unsafe fn run() -> ResultGuide {
    if SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2).is_null() {
        return Err("dpi");
    }
    match std::env::args().nth(1).as_deref() {
        Some("history") => return agent::watch_focus(),
        Some("overlay") => return cursor::serve(),
        Some("restore") => return cursor::restore(),
        _ => (),
    }
    if std::env::args().nth(1).as_deref() == Some("agent") {
        return agent::serve();
    }
    if std::env::args().nth(1).as_deref() == Some("ui") {
        return actions::serve();
    }
    if std::env::args().nth(1).as_deref() == Some("list") {
        let mut choices = Vec::<Choice>::new();
        if EnumWindows(Some(collect), (&mut choices as *mut Vec<Choice>) as LPARAM) == 0 {
            return Err("list");
        }
        println!("{}", json!(choices));
        return Ok(());
    }
    let mut line = String::new();
    io::stdin().read_line(&mut line).map_err(|_| "input")?;
    let choice: Choice = serde_json::from_str(&line).map_err(|_| "input")?;
    let h = choice.hwnd as HWND;
    let start = Instant::now();
    STAGE.set("wait_focus");
    while GetForegroundWindow() != h {
        if start.elapsed() > Duration::from_secs(10) {
            return Err("focus");
        }
        thread::sleep(Duration::from_millis(35));
    }
    // Let activation settle before arming the single shot.
    thread::sleep(Duration::from_millis(180));
    STAGE.set("accept_focus");
    if GetForegroundWindow() != h {
        REASON.set("foreground");
        return Err("changed");
    }
    let identity = identify(h);
    if identity.as_ref() != Some(&choice) {
        REASON.set(match identity {
            None => "unavailable",
            Some(c) if c.pid != choice.pid || c.tid != choice.tid => "identity",
            _ => "title",
        });
        return Err("changed");
    }
    TARGET.set(choice.hwnd);
    TITLE.with(|t| *t.borrow_mut() = choice.title.clone());
    STAGE.set("before_capture");
    // Hooks are out of context, local to this short-lived helper.
    for (first, last, pid) in [
        (EVENT_SYSTEM_FOREGROUND, EVENT_SYSTEM_FOREGROUND, 0),
        (EVENT_SYSTEM_MOVESIZESTART, EVENT_OBJECT_END, choice.pid),
    ] {
        if SetWinEventHook(
            first,
            last,
            null_mut(),
            Some(changed),
            pid,
            0,
            WINEVENT_OUTOFCONTEXT,
        )
        .is_null()
        {
            return Err("watch");
        }
    }
    let frame = geometry(h).ok_or_else(|| {
        REASON.set("geometry");
        "capture"
    })?;
    if !valid(&choice, &frame) {
        return Err("changed");
    }
    STAGE.set("capture");
    let png = capture(h, &frame).ok_or("capture")?;
    STAGE.set("after_capture");
    if !valid(&choice, &frame) {
        return Err("changed");
    }
    println!(
        "{}",
        json!({"frame":frame,"png":png,"sameCaption":DUPLICATES.get()})
    );
    io::stdout().flush().map_err(|_| "pipe")?;
    drop(png);
    STAGE.set("waiting");
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        for line in io::stdin().lock().lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    while start.elapsed() < Duration::from_secs(45) {
        let message = rx.recv_timeout(Duration::from_millis(35));
        if !valid(&choice, &frame) {
            return Err("changed");
        }
        match message {
            Ok(line) => {
                if line != "check" {
                    let [x, y]: [i32; 2] = serde_json::from_str(&line).map_err(|_| "input")?;
                    let hit = WindowFromPoint(POINT { x, y });
                    if hit.is_null() || GetAncestor(hit, GA_ROOT) != h {
                        return Err("covered");
                    }
                }
                println!("{{\"valid\":true}}");
                io::stdout().flush().map_err(|_| "pipe")?;
            }
            Err(mpsc::RecvTimeoutError::Disconnected) => return Ok(()),
            _ => (),
        }
    }
    Err("timeout")
}
fn main() {
    if let Err(reason) = unsafe { run() } {
        println!(
            "{}",
            json!({"error":reason,"stage":STAGE.get(),"reason":REASON.get(),"event":DIRTY.get(),"sameCaption":DUPLICATES.get()})
        )
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ignore_only_duplicate_top_level_caption() {
        TITLE.with(|title| *title.borrow_mut() = "Untitled".into());
        let name = EVENT_OBJECT_NAMECHANGE;
        let same = || Some("Untitled".to_string());
        assert!(repeated_caption(name, true, OBJID_WINDOW, 0, same));
        assert!(!repeated_caption(name, true, OBJID_WINDOW, 0, || Some(
            "Different".into()
        )));
        assert!(!repeated_caption(name, true, OBJID_WINDOW, 0, || None));
        assert!(!repeated_caption(name, false, OBJID_WINDOW, 0, same));
        assert!(!repeated_caption(name, true, OBJID_CLIENT, 0, same));
        assert!(!repeated_caption(name, true, OBJID_WINDOW, 1, same));
        assert!(!repeated_caption(
            EVENT_OBJECT_LOCATIONCHANGE,
            true,
            OBJID_WINDOW,
            0,
            same
        ));
        assert!(invalidates(name, true, OBJID_WINDOW));
    }
    #[test]
    fn stale_window_metadata_is_rejected() {
        let c = Choice {
            hwnd: 1,
            pid: 2,
            tid: 3,
            title: "ChatGPT".into(),
        };
        let f = Frame {
            x: -1480,
            y: 240,
            width: 1080,
            height: 790,
            dpi: 144,
        };
        let valid =
            |hwnd, window, frame, dirty| unchanged(&c, &f, hwnd, Some(window), Some(frame), dirty);
        assert!(valid(1, c.clone(), f, false));
        assert!(!valid(2, c.clone(), f, false));
        assert!(!valid(1, c.clone(), f, true));
        assert!(!valid(
            1,
            Choice {
                pid: 9,
                ..c.clone()
            },
            f,
            false
        ));
        assert!(!valid(
            1,
            Choice {
                title: "Outra aba".into(),
                ..c.clone()
            },
            f,
            false
        ));
        for new in [
            Frame { x: -1200, ..f },
            Frame { height: 500, ..f },
            Frame { dpi: 96, ..f },
        ] {
            assert!(!valid(1, c.clone(), new, false));
        }
    }
    #[test]
    fn rejects_blank_and_converts_bgra() {
        assert!(encode(vec![0; 8], 2, 1).is_none());
        let png = STANDARD
            .decode(encode(vec![1, 2, 3, 0, 5, 6, 7, 0], 2, 1).unwrap())
            .unwrap();
        let mut reader = png::Decoder::new(io::Cursor::new(png)).read_info().unwrap();
        let mut pixels = [0; 8];
        reader.next_frame(&mut pixels).unwrap();
        assert_eq!(pixels, [3, 2, 1, 255, 7, 6, 5, 255]);
    }
    #[test]
    fn focus_scroll_and_layout_invalidate() {
        for event in [
            EVENT_OBJECT_LOCATIONCHANGE,
            EVENT_OBJECT_CONTENTSCROLLED,
            EVENT_OBJECT_REORDER,
            EVENT_OBJECT_NAMECHANGE,
            EVENT_OBJECT_VALUECHANGE,
        ] {
            assert!(invalidates(event, true, 0));
            assert!(!invalidates(event, false, 0));
        }
        assert!(invalidates(EVENT_SYSTEM_FOREGROUND, false, 0));
        assert!(!invalidates(EVENT_OBJECT_LOCATIONCHANGE, true, OBJID_CARET));
    }
}
