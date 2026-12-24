use super::*;
use actions::{foreground, pump, reply, standard};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
};

fn overlay(style: u32) -> bool {
    style & (WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_TRANSPARENT) != 0
}

unsafe fn eligible(h: HWND) -> bool {
    !overlay(GetWindowLongW(h, GWL_EXSTYLE) as u32)
}

// A menu is a temporary surface of the authorized owner, never a focus candidate.
unsafe fn popup(owner: &Choice) -> Option<Choice> {
    let h = owner.hwnd as HWND;
    let mut p = GetForegroundWindow();
    if p == h {
        let mut gui = GUITHREADINFO {
            cbSize: std::mem::size_of::<GUITHREADINFO>() as u32,
            ..Default::default()
        };
        if GetGUIThreadInfo(owner.tid, &mut gui) == 0
            || gui.hwndMenuOwner.is_null()
            || GetAncestor(gui.hwndMenuOwner, GA_ROOT) != h
        {
            return None;
        }
        let class: Vec<u16> = "#32768\0".encode_utf16().collect();
        p = null_mut();
        loop {
            p = FindWindowExW(null_mut(), p, class.as_ptr(), std::ptr::null());
            if p.is_null() {
                return None;
            }
            if GetWindowThreadProcessId(p, null_mut()) == owner.tid && IsWindowVisible(p) != 0 {
                break;
            }
        }
    } else if p.is_null() || GetAncestor(p, GA_ROOTOWNER) != h {
        return None;
    }
    let mut pid = 0;
    let tid = GetWindowThreadProcessId(p, &mut pid);
    if pid != owner.pid
        || tid == 0
        || IsWindowVisible(p) == 0
        || IsIconic(p) != 0
        || GetWindowLongW(p, GWL_STYLE) as u32 & WS_POPUP == 0
        || GetWindowLongW(p, GWL_EXSTYLE) as u32 & WS_EX_TRANSPARENT != 0
    {
        return None;
    }
    Some(Choice {
        hwnd: p as usize,
        pid,
        tid,
        title: window_title(p).unwrap_or_default(),
    })
}

thread_local! {
    static OWNER: RefCell<Option<Choice>> = const { RefCell::new(None) };
}

// Revalidate the same owner and the same surface on capture and immediately before input.
pub(super) unsafe fn valid(c: &Choice, f: &Frame) -> bool {
    pump();
    OWNER.with_borrow(|bound| {
        let Some(owner) = bound else {
            return false;
        };
        let h = owner.hwnd as HWND;
        if !eligible(h) || identify(h).as_ref() != Some(owner) {
            return false;
        }
        match popup(owner) {
            Some(p) => p == *c && geometry(c.hwnd as HWND) == Some(*f) && DIRTY.get().is_none(),
            None => owner == c && super::valid(c, f),
        }
    })
}

#[test]
fn ignores_overlay_styles() {
    assert!(!overlay(WS_EX_APPWINDOW));
    for style in [WS_EX_TOPMOST, WS_EX_TOOLWINDOW, WS_EX_TRANSPARENT] {
        assert!(overlay(style | WS_EX_LAYERED));
    }
}

unsafe fn blit(dc: HDC, f: &Frame) -> i32 {
    let screen = GetDC(null_mut());
    if screen.is_null() {
        return 0;
    }
    let ok = BitBlt(
        dc,
        0,
        0,
        f.width,
        f.height,
        screen,
        f.x,
        f.y,
        SRCCOPY | CAPTUREBLT,
    );
    ReleaseDC(null_mut(), screen);
    ok
}

// Keep only foreground identities. No screenshots, input or titles are sent
// by this watcher. On EOF (Electron exit) release the WinEvent hook.
unsafe extern "system" fn remember(
    _: HWINEVENTHOOK,
    _: u32,
    h: HWND,
    _: i32,
    _: i32,
    _: u32,
    _: u32,
) {
    if !h.is_null() && eligible(h) && IsWindowVisible(h) != 0 && IsIconic(h) == 0 {
        let mut pid = 0;
        let tid = GetWindowThreadProcessId(h, &mut pid);
        if tid != 0 && pid != 0 {
            let _ = reply(json!({"hwnd":h as usize,"pid":pid,"tid":tid}));
        }
    }
}
pub(super) unsafe fn watch_focus() -> ResultGuide {
    let hook = SetWinEventHook(
        EVENT_SYSTEM_FOREGROUND,
        EVENT_SYSTEM_FOREGROUND,
        null_mut(),
        Some(remember),
        0,
        0,
        WINEVENT_OUTOFCONTEXT,
    );
    if hook.is_null() {
        return Err("watch");
    }
    remember(hook, 0, GetForegroundWindow(), 0, 0, 0, 0);
    let here = windows_sys::Win32::System::Threading::GetCurrentThreadId();
    let mut msg = MSG::default();
    PeekMessageW(&mut msg, null_mut(), 0, 0, PM_NOREMOVE);
    thread::spawn(move || {
        let _ = io::stdin().read_line(&mut String::new());
        PostThreadMessageW(here, WM_QUIT, 0, 0);
    });
    while GetMessageW(&mut msg, null_mut(), 0, 0) > 0 {
        DispatchMessageW(&msg);
    }
    UnhookWinEvent(hook);
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "snake_case", deny_unknown_fields)]
enum Request {
    Begin {
        card: usize,
    },
    Check,
    List,
    Focus {
        choice: Choice,
    },
    Observe {
        choice: Choice,
        surface: Option<Choice>,
        masks: Vec<[i32; 4]>,
    },
    Act {
        action: String,
        point: Option<[i32; 2]>,
        key: Option<String>,
        text: Option<String>,
    },
}
unsafe fn app(pid: u32) -> String {
    let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if handle.is_null() {
        return String::new();
    }
    let mut buf = [0u16; 1024];
    let mut size = buf.len() as u32;
    let ok = QueryFullProcessImageNameW(handle, 0, buf.as_mut_ptr(), &mut size);
    CloseHandle(handle);
    if ok == 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..size as usize])
        .rsplit('\\')
        .next()
        .unwrap_or_default()
        .to_owned()
}
pub(super) unsafe fn serve() -> ResultGuide {
    if !standard(GetCurrentProcessId()) {
        return Err("privilege");
    }
    input::watch_agent()?;
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        for line in io::stdin().lock().lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    let mut notified = false;
    let mut observed: Option<(Choice, Frame)> = None;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(185) {
        pump();
        input::cancelled()?;
        if !notified && input::interrupted() {
            notified = true;
            observed = None;
            reply(json!({"operatorActive":true}))?;
        }
        let line = match rx.recv_timeout(Duration::from_millis(12)) {
            Ok(l) => l,
            Err(mpsc::RecvTimeoutError::Timeout) => continue,
            Err(_) => return Ok(()),
        };
        let req: Request = serde_json::from_str(&line).map_err(|_| "input")?;
        if let Request::Begin { card } = req {
            observed = None;
            let (idle, edits) = input::begin_step(card);
            if idle {
                notified = false;
            }
            reply(json!({"idle":idle,"edits":edits}))?;
            continue;
        }
        if !matches!(req, Request::List) && input::interrupted() {
            observed = None;
            reply(json!({"paused":true}))?;
            continue;
        }
        if matches!(req, Request::Check) {
            reply(json!({"ok":true}))?;
            continue;
        }
        let last = observed.take();
        match req {
            Request::Begin { .. } | Request::Check => unreachable!(),
            Request::List => {
                let mut choices = Vec::<Choice>::new();
                if EnumWindows(Some(collect), (&mut choices as *mut Vec<Choice>) as LPARAM) == 0 {
                    return Err("list");
                }
                let windows: Vec<_> = choices
                    .iter()
                    .filter(|c| eligible(c.hwnd as HWND))
                    .map(|c| json!({"choice":c,"app":app(c.pid),"exStyle":GetWindowLongW(c.hwnd as HWND,GWL_EXSTYLE) as u32}))
                    .collect();
                reply(json!({"windows":windows,"active":GetForegroundWindow() as usize}))?;
            }
            Request::Focus { choice } => {
                if !standard(choice.pid) {
                    return Err("privilege");
                }
                if !eligible(choice.hwnd as HWND) {
                    return Err("focus");
                }
                if let Some(surface) = popup(&choice) {
                    reply(json!({"focused":true,"surface":surface}))?;
                    continue;
                }
                match foreground(&choice, false) {
                    Err("paused") => {
                        reply(json!({"paused":true}))?;
                        continue;
                    }
                    result => result?,
                }
                reply(json!({"focused":true}))?;
            }
            Request::Observe {
                choice,
                surface,
                masks,
            } => {
                if !standard(choice.pid) {
                    return Err("privilege");
                }
                OWNER.with_borrow_mut(|o| *o = Some(choice.clone()));
                let choice = surface.unwrap_or(choice);
                let h = choice.hwnd as HWND;
                let Some(f) = geometry(h) else {
                    reply(json!({"stale":true}))?;
                    continue;
                };
                if !valid(&choice, &f) {
                    reply(json!({"stale":true}))?;
                    continue;
                }
                let png = render(h, &f, &masks, |dc| blit(dc, &f)).ok_or("capture")?;
                if !valid(&choice, &f) {
                    reply(json!({"stale":true}))?;
                    continue;
                }
                observed = Some((choice, f));
                reply(json!({"frame":f,"png":png}))?;
            }
            Request::Act {
                action,
                point,
                key,
                text,
            } => {
                let (c, f) = last.ok_or("observe")?;
                let p = match point {
                    Some([x, y]) if (0..f.width).contains(&x) && (0..f.height).contains(&y) => {
                        [x + f.x, y + f.y]
                    }
                    None if action == "key" || action == "text" => {
                        [f.x + f.width / 2, f.y + f.height / 2]
                    }
                    _ => return Err("point"),
                };
                let result = if action == "text" {
                    input::type_text(&c, &f, text.as_deref().ok_or("input")?)
                } else {
                    input::dispatch(&c, &f, p, &action, key.as_deref())
                };
                if result.is_ok() && action == "hover" {
                    let mut cursor = POINT::default();
                    if GetCursorPos(&mut cursor) == 0
                        || [cursor.x, cursor.y] != p
                        || !valid(&c, &f)
                        || !actions::owns(c.hwnd as HWND, p)
                    {
                        reply(json!({"applied":false}))?;
                        continue;
                    }
                }
                match result {
                    Err("paused") => {
                        reply(json!({"paused":true}))?;
                        continue;
                    }
                    Err("partial-text") => {
                        reply(json!({"partial":true}))?;
                        continue;
                    }
                    Err("changed") => {
                        reply(json!({"stale":true}))?;
                        continue;
                    }
                    result => result?,
                }
                reply(json!({"applied":true}))?;
            }
        }
    }
    Err("timeout")
}
