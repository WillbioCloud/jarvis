use super::*;
use std::path::PathBuf;

// Flatten the M/L/C/Z path of the orb SVG. Reuse the same silhouette, inner
// stroke and hot spot for each Windows cursor instead of an overlay HWND.
fn outline() -> Vec<(f64, f64)> {
    let svg = include_str!("../../../src/components/orbPointer.svg");
    let path = svg
        .split_once("id=\"stroke0_orb_live\" d=\"")
        .unwrap()
        .1
        .split('"')
        .next()
        .unwrap();
    let mut vertices = Vec::new();
    let mut last = (0., 0.);
    for segment in path.split_inclusive(['M', 'L', 'C', 'Z']).skip(1) {
        let coords: Vec<f64> = segment[..segment.len() - 1]
            .split_whitespace()
            .map(|v| v.parse().unwrap())
            .collect();
        match coords.as_slice() {
            &[x, y] => vertices.push((x, y)),
            &[a, b, c, d, x, y] => {
                for i in 1..=16 {
                    let t = i as f64 / 16.;
                    let u = 1. - t;
                    let cubic = |p: f64, q: f64, r: f64, s: f64| {
                        u * u * u * p + 3. * u * u * t * q + 3. * u * t * t * r + t * t * t * s
                    };
                    vertices.push((cubic(last.0, a, c, x), cubic(last.1, b, d, y)));
                }
            }
            _ => unreachable!(),
        }
        last = *vertices.last().unwrap();
    }
    vertices
}
fn resource() -> Vec<u8> {
    // RT_CURSOR resource: hot spot, BITMAPINFOHEADER, bottom-up BGRA and AND mask.
    const N: usize = 32;
    let mut buf = vec![0u8; 44 + N * N * 4 + N * N / 8];
    buf[..4].copy_from_slice(&[2, 0, 2, 0]);
    buf[4..8].copy_from_slice(&40u32.to_le_bytes());
    buf[8..12].copy_from_slice(&(N as u32).to_le_bytes());
    buf[12..16].copy_from_slice(&(2 * N as u32).to_le_bytes());
    buf[16..20].copy_from_slice(&[1, 0, 32, 0]);
    let outline = outline();
    for row in 0..N {
        for col in 0..N {
            let mut bgra = [0u32; 4];
            for sample in 0..16 {
                let x = (col as f64 + (sample % 4) as f64 / 4.) * 313. / N as f64;
                let y = (row as f64 + (sample / 4) as f64 / 4.) * 313. / N as f64;
                let mut inside = false;
                let mut edge = false;
                for line in outline.windows(2) {
                    let [(a, b), (c, d)] = [line[0], line[1]];
                    let (dx, dy) = (c - a, d - b);
                    if (b > y) != (d > y) && x < (y - b) * dx / dy + a {
                        inside = !inside
                    }
                    let t = (((x - a) * dx + (y - b) * dy) / (dx * dx + dy * dy)).clamp(0., 1.);
                    edge |= (x - a - t * dx).hypot(y - b - t * dy) <= 14.;
                }
                if inside {
                    let color = if edge {
                        [0x15, 0x13, 0x12, 255]
                    } else {
                        [0xf8, 0xf8, 0xfd, 255]
                    };
                    for i in 0..4 {
                        bgra[i] += color[i]
                    }
                }
            }
            let pos = (N - 1 - row) * N + col;
            for i in 0..4 {
                buf[44 + pos * 4 + i] = (bgra[i] / 16) as u8
            }
            if bgra[3] == 0 {
                buf[44 + N * N * 4 + pos / 8] |= 128 >> (pos % 8)
            }
        }
    }
    buf
}
fn marker() -> Result<PathBuf, &'static str> {
    Ok(
        PathBuf::from(std::env::var_os("JARVIS_CURSOR_DIR").ok_or("cursor_dir")?)
            .join("jarvis-cursor.active"),
    )
}
pub unsafe fn restore() -> ResultGuide {
    let path = marker()?;
    if !path.exists() {
        return Ok(());
    }
    if SystemParametersInfoW(SPI_SETCURSORS, 0, null_mut(), 0) == 0 {
        return Err("restore");
    }
    std::fs::remove_file(path).map_err(|_| "restore")
}
struct Guard;
impl Drop for Guard {
    fn drop(&mut self) {
        unsafe {
            let _ = restore();
        }
    }
}
pub unsafe fn serve() -> ResultGuide {
    let bytes = resource();
    let _file = std::fs::File::create_new(marker()?).map_err(|_| "cursor_busy")?;
    let _guard = Guard;
    for id in [OCR_NORMAL, OCR_HAND, OCR_IBEAM, OCR_CROSS, OCR_APPSTARTING] {
        let h =
            CreateIconFromResourceEx(bytes.as_ptr(), bytes.len() as u32, 0, 0x00030000, 32, 32, 0);
        if h.is_null() || SetSystemCursor(h, id) == 0 {
            return Err("cursor");
        }
    }
    actions::reply(json!({"ready":true}))?;
    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        for line in io::stdin().lock().lines().map_while(Result::ok) {
            if tx.send(line).is_err() {
                break;
            }
        }
    });
    while let Ok(line) = rx.recv_timeout(Duration::from_secs(185)) {
        let [x, y, to_x, to_y]: [i32; 4] = serde_json::from_str(&line).map_err(|_| "point")?;
        for i in 0..=30 {
            let t = i as f64 / 30.;
            let k = t * t * (3. - 2. * t);
            let v = |a: i32, b: i32| (a as f64 + (b as f64 - a as f64) * k).round() as i32;
            if SetCursorPos(v(x, to_x), v(y, to_y)) == 0 {
                return Err("move");
            }
            match rx.recv_timeout(Duration::from_millis(14)) {
                Err(mpsc::RecvTimeoutError::Timeout) => (),
                _ => return Ok(()),
            }
        }
        actions::reply(json!({"moved":true}))?;
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    #[test]
    fn path_is_closed_and_resource_has_pixels() {
        let shape = super::outline();
        assert_eq!(shape.first(), shape.last());
        let buf = super::resource();
        assert!(buf[44..4140].iter().filter(|&&v| v == 255).count() > 200);
    }
}
