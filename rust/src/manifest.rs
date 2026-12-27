// A chunk is a borrowed slice of a JSONL file. Only LF offsets are
// returned. The host keeps control of file descriptors, UTF-8 and durability.
use std::cell::RefCell;
const MAX: usize = 65536;
#[derive(Default)]
struct Chunk {
    bytes: Vec<u8>,
    offsets: Vec<u32>,
}
thread_local! { static CHUNK: RefCell<Chunk> = RefCell::new(Chunk::default()); }

#[unsafe(no_mangle)]
pub extern "C" fn manifest_input(size: usize) -> *mut u8 {
    if size == 0 || size > MAX {
        return std::ptr::null_mut();
    }
    CHUNK.with_borrow_mut(|c| {
        c.bytes.resize(size, 0);
        c.bytes.as_mut_ptr()
    })
}

fn scan(c: &mut Chunk) {
    c.offsets.clear();
    for (i, &byte) in c.bytes.iter().enumerate() {
        if byte == b'\n' {
            c.offsets.push(i as u32)
        }
    }
    c.bytes.fill(0);
    c.bytes.clear();
}

#[unsafe(no_mangle)]
pub extern "C" fn manifest_scan() -> usize {
    CHUNK.with_borrow_mut(|c| {
        scan(c);
        c.offsets.len()
    })
}
#[unsafe(no_mangle)]
pub extern "C" fn manifest_offsets() -> *const u32 {
    CHUNK.with_borrow(|c| c.offsets.as_ptr())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn committed_rows_only() {
        let mut c = Chunk {
            bytes: "甲\n\n乙\r\n尾".as_bytes().to_vec(),
            ..Chunk::default()
        };
        scan(&mut c);
        assert_eq!(c.offsets, [3, 4, 9]);
        assert!(c.bytes.is_empty());
        scan(&mut c);
        assert!(c.offsets.is_empty());
        assert!(manifest_input(MAX + 1).is_null());
    }
}
