use super::*;
use actions::{foreground, pump, reply, standard};
use windows_sys::Win32::System::Threading::{
    GetCurrentProcessId, OpenProcess, QueryFullProcessImageNameW, PROCESS_QUERY_LIMITED_INFORMATION,
};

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
    if !h.is_null() && IsWindowVisible(h) != 0 && IsIconic(h) == 0 {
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
                    .map(|c| json!({"choice":c,"app":app(c.pid)}))
                    .collect();
                reply(json!({"windows":windows,"active":GetForegroundWindow() as usize}))?;
            }
            Request::Focus { choice } => {
                if !standard(choice.pid) {
                    return Err("privilege");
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
            Request::Observe { choice, masks } => {
                if !standard(choice.pid) {
                    return Err("privilege");
                }
                let h = choice.hwnd as HWND;
                let f = geometry(h).ok_or("changed")?;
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
