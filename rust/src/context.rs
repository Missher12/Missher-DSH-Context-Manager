// Dense, short-lived inputs. No model text or session identifiers survive a call.
use std::cell::RefCell;
const LIMIT: usize = 50000;
const SAFE: f64 = 9_007_199_254_740_991.;
#[derive(Default)]
struct Frame {
    data: Vec<f64>,
    out: Vec<f64>,
    text: Vec<u16>,
}
thread_local! {static FRAME:RefCell<Frame>=RefCell::new(Frame::default());}
#[unsafe(no_mangle)]
pub extern "C" fn context_input(size: usize) -> *mut f64 {
    if size == 0 || size > LIMIT * 6 {
        return std::ptr::null_mut();
    }
    FRAME.with_borrow_mut(|f| {
        f.data.resize(size, 0.);
        f.data.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn context_text(size: usize) -> *mut u16 {
    if size == 0 || size > 2_097_152 {
        return std::ptr::null_mut();
    }
    FRAME.with_borrow_mut(|f| {
        f.text.resize(size, 0);
        f.text.as_mut_ptr()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn context_output() -> *const f64 {
    FRAME.with_borrow(|f| f.out.as_ptr())
}
fn valid(x: f64) -> bool {
    (0.0..=SAFE).contains(&x) && x.trunc() == x
}
// Preserve missing fields and retries. Empty attempts never count as zero-token receipts.
fn totals(data: &[f64], out: &mut Vec<f64>) -> bool {
    if data.len() % 5 != 0 {
        return false;
    }
    out.resize(18, 0.);
    for r in data.chunks_exact(5) {
        if !r[..4].iter().all(|v| *v == -1. || valid(*v)) || !matches!(r[4], 0.0 | 1.0) {
            return false;
        }
        out[16] += r[4];
        if r[..4].iter().all(|v| *v < 0.) {
            out[15] += 1.;
            continue;
        }
        for i in 0..4 {
            if r[i] < 0. {
                out[3 * i + 2] += 1.
            } else {
                out[3 * i] += r[i];
                out[3 * i + 1] += 1.
            }
        }
        if r[..3].iter().any(|v| *v < 0.) {
            out[14] += 1.
        } else {
            out[12] += r[0] + r[1] + r[2];
            out[13] += 1.;
            out[17] += r[1]
        }
    }
    out.iter().all(|x| valid(*x))
}
// Callers intern keys per snapshot. Never share identifiers across branches.
fn latest(data: &[f64], out: &mut Vec<f64>) -> bool {
    if data.len() % 2 != 0 || data.len() > LIMIT * 2 {
        return false;
    }
    let mut last = vec![None; data.len() / 2];
    let mut reopened = vec![false; last.len()];
    for (i, row) in data.chunks_exact(2).enumerate() {
        let k = row[0] as usize;
        if k >= last.len() || !valid(row[0]) || !matches!(row[1], 0. | 1. | 2.) {
            return false;
        }
        if row[1] == 2. {
            reopened[k] = false
        }
        if row[1] == 1. && last[k].is_some_and(|j: usize| data[j * 2 + 1] == 2.) {
            reopened[k] = true
        }
        last[k] = Some(i);
    }
    for (k, i) in last.into_iter().enumerate() {
        if let Some(i) = i {
            out.extend([i as f64, reopened[k] as u8 as f64])
        }
    }
    true
}
fn buckets(data: &[f64], out: &mut Vec<f64>) -> bool {
    if data.len() % 2 != 0 {
        return false;
    }
    out.resize(64, 0.);
    for row in data.chunks_exact(2) {
        if !valid(row[0]) || row[0] >= 32. || !valid(row[1]) {
            return false;
        }
        let i = row[0] as usize * 2;
        out[i] += 1.;
        out[i + 1] += row[1]
    }
    out.iter().all(|x| valid(*x))
}
// UTF-16 offsets refer to the original JS string, including astral characters.
// Emit possible sentence boundaries; the adapter still enforces origin and secret filters.
fn boundaries(text: &[u16], out: &mut Vec<f64>) -> bool {
    for (i, v) in text.iter().enumerate() {
        if matches!(v, 10 | 13 | 0x3002 | 0xff01 | 0xff1f | 0xff1b | 0x3b) {
            if out.len() >= LIMIT {
                return false;
            }
            out.push((i + 1) as f64)
        }
    }
    out.push((text.len() + 1) as f64);
    true
}
#[unsafe(no_mangle)]
pub extern "C" fn context_run(op: u32) -> i32 {
    FRAME.with_borrow_mut(|f| {
        let Frame { data, out, text } = f;
        out.clear();
        let ok = match op {
            1 => totals(data, out),
            2 => latest(data, out),
            3 => buckets(data, out),
            8 | 9 => crate::order::order(data, op == 8, out),
            5 => crate::budget::headroom(data, out),
            6 => crate::budget::economics(data, out),
            7 => crate::budget::allowance(data, out),
            10 => crate::pricing::price_groups(data, out),
            4 | 11 => {
                let result = if op == 4 {
                    boundaries(text, out)
                } else {
                    crate::search::rows(text, out)
                };
                text.fill(0);
                text.clear();
                result
            }
            _ => false,
        };
        if ok { out.len() as i32 } else { -1 }
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sparse_receipts() {
        let mut o = vec![];
        assert!(totals(
            &[-1., -1., -1., -1., 0., 0., 3., 0., -1., 1.],
            &mut o
        ));
        assert_eq!(o[11..], [1., 3., 1., 0., 1., 1., 3.]);
    }
    #[test]
    fn bad_amount() {
        assert!(!totals(&[1., -2., 1., 1., 0.], &mut vec![]))
    }
    #[test]
    fn task_lifecycle() {
        let mut o = vec![];
        assert!(latest(&[0., 1., 0., 2., 1., 0., 0., 1.], &mut o));
        assert_eq!(o, [3., 1., 2., 0.])
    }
    #[test]
    fn positions() {
        let mut o = vec![];
        assert!(boundaries(
            &"🌸。a".encode_utf16().collect::<Vec<_>>(),
            &mut o
        ));
        assert_eq!(o, [3., 5.])
    }
}
