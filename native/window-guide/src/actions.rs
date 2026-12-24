use super::*;
use windows_sys::Win32::{Security::*, System::Threading::*};

pub(super) fn reply(value: serde_json::Value) -> ResultGuide {
    println!("{value}");
    io::stdout().flush().map_err(|_| "pipe")
}

pub(super) unsafe fn standard(pid: u32) -> bool {
    let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
    if process.is_null() {
        return false;
    }
    let mut token = null_mut();
    let opened = OpenProcessToken(process, TOKEN_QUERY, &mut token);
    CloseHandle(process);
    if opened == 0 {
        return false;
    }
    let mut elevation = TOKEN_ELEVATION::default();
    let mut size = 0;
    let queried = GetTokenInformation(
        token,
        TokenElevation,
        (&mut elevation as *mut TOKEN_ELEVATION).cast(),
        size_of::<TOKEN_ELEVATION>() as u32,
        &mut size,
    );
    CloseHandle(token);
    queried != 0 && elevation.TokenIsElevated == 0
}

pub(super) unsafe fn owns(h: HWND, p: [i32; 2]) -> bool {
    let [x, y] = p;
    let hit = WindowFromPoint(POINT { x, y });
    if hit.is_null() {
        return false;
    }
    let root = GetAncestor(hit, GA_ROOT);
    if root == h {
        return true;
    }
    // A native menu can live in its own non-activating popup HWND.
    // Never accept an unrelated overlay, even from the same application.
    let mut owner_pid = 0;
    let mut popup_pid = 0;
    GetWindowThreadProcessId(h, &mut owner_pid);
    GetWindowThreadProcessId(root, &mut popup_pid);
    owner_pid != 0
        && owner_pid == popup_pid
        && GetWindowLongW(root, GWL_STYLE) as u32 & WS_POPUP != 0
        && GetWindow(root, GW_OWNER) == h
}

unsafe fn caption(h: HWND, p: [i32; 2], kind: u32) -> bool {
    let [x, y] = p;
    if i16::try_from(x).is_err() || i16::try_from(y).is_err() || !owns(h, p) {
        return false;
    }
    let packed = ((y as u16 as usize) << 16) | (x as u16 as usize);
    let mut hit = 0usize;
    if SendMessageTimeoutW(
        h,
        WM_NCHITTEST,
        0,
        packed as isize,
        SMTO_ABORTIFHUNG,
        300,
        &mut hit,
    ) == 0
    {
        return false;
    }
    // WPF can report HTCAPTION for DWM-managed caption buttons.
    // Require the exact enabled system button center again at dispatch.
    hit == kind as usize
        || (hit == HTCAPTION as usize
            && GetWindowLongW(h, GWL_STYLE) as u32
                & if kind == HTCLOSE {
                    WS_SYSMENU
                } else {
                    WS_MINIMIZEBOX
                }
                != 0
            && button_center(h, kind == HTCLOSE) == Some(p))
}

unsafe fn button_center(h: HWND, closing: bool) -> Option<[i32; 2]> {
    let mut title = TITLEBARINFOEX::default();
    title.cbSize = size_of::<TITLEBARINFOEX>() as u32;
    let mut result = 0;
    if SendMessageTimeoutW(
        h,
        WM_GETTITLEBARINFOEX,
        0,
        (&mut title as *mut TITLEBARINFOEX) as isize,
        SMTO_ABORTIFHUNG,
        300,
        &mut result,
    ) == 0
    {
        return None;
    }
    let r = title.rgrect[if closing { 5 } else { 2 }];
    if title.rgstate[if closing { 5 } else { 2 }] != 0 {
        return None;
    }
    if r.right <= r.left || r.bottom <= r.top {
        return None;
    }
    let p = [
        r.left + (r.right - r.left) / 2,
        r.top + (r.bottom - r.top) / 2,
    ];
    Some(p)
}

unsafe fn button(h: HWND, closing: bool) -> Option<[i32; 2]> {
    let p = button_center(h, closing)?;
    caption(h, p, if closing { HTCLOSE } else { HTMINBUTTON }).then_some(p)
}

pub(super) fn pump() {
    unsafe {
        let mut msg = MSG::default();
        while PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) != 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }
    }
}

#[derive(Deserialize)]
struct Command {
    op: String,
    hwnd: Option<usize>,
    point: Option<[i32; 2]>,
    activate: Option<bool>,
    action: Option<String>,
    key: Option<String>,
}

// User activity may temporarily take focus. Reacquire only the original
// identity. No dispatch, capture or receipt is allowed while focus is away.
pub(super) unsafe fn foreground(c: &Choice, allow_caption_change: bool) -> ResultGuide {
    let h = c.hwnd as HWND;
    let started = Instant::now();
    let mut retry = Duration::ZERO;
    loop {
        pump();
        crate::input::check()?;
        let mut pid = 0;
        if GetWindowThreadProcessId(h, &mut pid) != c.tid
            || pid != c.pid
            || IsWindowVisible(h) == 0
            || (!allow_caption_change && window_title(h).as_ref() != Some(&c.title))
        {
            return Err("changed");
        }
        if GetForegroundWindow() == h && IsIconic(h) == 0 {
            let now = identify(h).ok_or("changed")?;
            if now.pid != c.pid || now.tid != c.tid {
                return Err("changed");
            }
            if DIRTY.get().is_some_and(|e| e.0 == EVENT_SYSTEM_FOREGROUND) {
                DIRTY.set(None);
            }
            return Ok(());
        }
        if started.elapsed() >= Duration::from_secs(8) {
            return Err("focus");
        }
        if started.elapsed() >= retry {
            if retry == Duration::ZERO {
                reply(json!({"recovering":true}))?;
            }
            crate::input::check()?;
            if IsIconic(h) != 0 {
                ShowWindowAsync(h, SW_RESTORE);
            }
            if SetForegroundWindow(h) == 0 && GetForegroundWindow() != h {
                // The worker is a separate process. Temporarily synchronize focus
                // with the foreground UI thread only during window activation.
                let active = GetForegroundWindow();
                let mut active_pid = 0;
                let thread_id = GetWindowThreadProcessId(active, &mut active_pid);
                let here = GetCurrentThreadId();
                if thread_id != 0
                    && thread_id != here
                    && standard(active_pid)
                    && AttachThreadInput(here, thread_id, 1) != 0
                {
                    if crate::input::check().is_ok() {
                        BringWindowToTop(h);
                        SetForegroundWindow(h);
                    }
                    AttachThreadInput(here, thread_id, 0);
                }
            }
            retry = started.elapsed() + Duration::from_millis(350);
        }
        thread::sleep(Duration::from_millis(25));
    }
}

pub(super) unsafe fn serve() -> ResultGuide {
    let mut choices = Vec::<Choice>::new();
    let original = GetForegroundWindow();
    if original.is_null()
        || EnumWindows(Some(collect), (&mut choices as *mut Vec<Choice>) as LPARAM) == 0
    {
        return Err("list");
    }
    TARGET.set(original as usize);
    if SetWinEventHook(
        EVENT_SYSTEM_FOREGROUND,
        EVENT_SYSTEM_FOREGROUND,
        null_mut(),
        Some(changed),
        0,
        0,
        WINEVENT_OUTOFCONTEXT,
    )
    .is_null()
    {
        return Err("watch");
    }
    reply(json!({"choices":choices,"active":original as usize}))?;
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        for line in io::stdin().lock().lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    let mut selected: Option<(Choice, Frame)> = None;
    let mut armed = false;
    let _guard = crate::input::watch()?;
    let mut dispatched = false;
    let mut navigating = false;
    let mut sent = false;
    let start = Instant::now();
    while start.elapsed() < Duration::from_secs(120) {
        let input = rx.recv_timeout(Duration::from_millis(25));
        pump();
        crate::input::check()?;
        if navigating {
            match input {
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                Err(_) => return Ok(()),
                Ok(_) => return Err("input"),
            }
        }
        if armed && DIRTY.get().is_some() {
            return Err("changed");
        }
        if let Some((ref c, f)) = selected {
            if GetForegroundWindow() as usize != c.hwnd || DIRTY.get().is_some() {
                foreground(c, dispatched)?;
            }
            let h = c.hwnd as HWND;
            // An action may change the caption, never the window or its owner.
            let now = identify(h).ok_or("changed")?;
            if now.pid != c.pid
                || now.tid != c.tid
                || (!dispatched && now.title != c.title)
                || geometry(h) != Some(f)
            {
                return Err("changed");
            }
        }
        let line = match input {
            Ok(l) => l,
            Err(mpsc::RecvTimeoutError::Disconnected) => return Ok(()),
            _ => continue,
        };
        let cmd: Command = serde_json::from_str(&line).map_err(|_| "input")?;
        if matches!(cmd.op.as_str(), "pause" | "resume") {
            crate::input::pause(cmd.op == "pause");
            reply(json!({"valid":true}))?;
            continue;
        }
        let Some((ref mut choice, frame)) = selected else {
            if cmd.op == "navigate" {
                navigating = true;
                reply(json!({"valid":true}))?;
                continue;
            }
            if cmd.op != "bind" {
                return Err("input");
            }
            let c = choices
                .iter()
                .find(|v| Some(v.hwnd) == cmd.hwnd)
                .ok_or("input")?;
            let h = c.hwnd as HWND;
            if identify(h).as_ref() != Some(c) {
                return Err("changed");
            }
            if !standard(c.pid) || !standard(GetCurrentProcessId()) {
                return Err("privilege");
            }
            if h != original && cmd.activate != Some(true) {
                return Err("focus");
            }
            TARGET.set(c.hwnd);
            foreground(c, false)?;
            let frame = geometry(h).ok_or("changed")?;
            selected = Some((c.clone(), frame));
            reply(json!({"frame":frame}))?;
            continue;
        };
        let h = choice.hwnd as HWND;
        // Only the local executor can advance after a verified UIA receipt.
        // The HWND, owning thread, process, focus watch and geometry stay bound.
        if dispatched && !armed && cmd.op == "next" {
            choice.title = identify(h).ok_or("changed")?.title;
            dispatched = false;
            sent = false;
            reply(json!({"valid":true}))?;
            continue;
        }
        if dispatched && cmd.op != "input" {
            return Err("input");
        }
        match cmd.op.as_str() {
            "input" if dispatched && !armed && !sent => {
                let p = cmd.point.ok_or("input")?;
                crate::input::dispatch(
                    choice,
                    &frame,
                    p,
                    cmd.action.as_deref().ok_or("input")?,
                    cmd.key.as_deref(),
                )?;
                sent = true;
                reply(json!({"applied":true}))?;
            }
            "dispatch" if !armed => {
                dispatched = true;
                reply(json!({"valid":true}))?;
            }
            "check" => {
                if cmd.point.is_some_and(|p| !owns(h, p)) {
                    return Err("covered");
                }
                reply(json!({"valid":true}))?;
            }
            "minButton" | "closeButton" => {
                reply(json!({"point":button(h,cmd.op=="closeButton")}))?;
            }
            "armClose" if !armed => {
                TITLE.with(|v| *v.borrow_mut() = choice.title.clone());
                if SetWinEventHook(
                    EVENT_SYSTEM_MOVESIZESTART,
                    EVENT_OBJECT_END,
                    null_mut(),
                    Some(changed),
                    choice.pid,
                    0,
                    WINEVENT_OUTOFCONTEXT,
                )
                .is_null()
                {
                    return Err("watch");
                }
                armed = true;
                reply(json!({"valid":true}))?;
            }
            "minimize" | "close" => {
                let closing = cmd.op == "close";
                if closing && !armed {
                    return Err("input");
                }
                let point = cmd.point.ok_or("input")?;
                if !caption(h, point, if closing { HTCLOSE } else { HTMINBUTTON })
                    || !valid(choice, &frame)
                {
                    return Err("changed");
                }
                // Direct only the validated caption command to the pinned window.
                let command = if closing { SC_CLOSE } else { SC_MINIMIZE };
                if PostMessageW(h, WM_SYSCOMMAND, command as usize, 0) == 0 {
                    return Err("dispatch");
                }
                reply(json!({"applied":true}))?;
                let deadline = Instant::now() + Duration::from_millis(1400);
                loop {
                    pump();
                    crate::input::check()?;
                    let mut pid = 0;
                    let tid = GetWindowThreadProcessId(h, &mut pid);
                    let verified = if closing {
                        IsWindow(h) == 0
                    } else {
                        pid == choice.pid && tid == choice.tid && IsIconic(h) != 0
                    };
                    if verified || Instant::now() >= deadline {
                        return reply(json!({"verified":verified}));
                    }
                    thread::sleep(Duration::from_millis(35));
                }
            }
            _ => return Err("input"),
        }
    }
    Err("timeout")
}
