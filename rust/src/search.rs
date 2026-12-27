// UTF-16 strings have explicit lengths. Never match across rows, split a
// surrogate pair deliberately, or reserve a separator that a title can contain.
pub fn rows(text: &[u16], out: &mut Vec<f64>) -> bool {
    let Some((&size, rest)) = text.split_first() else {
        return false;
    };
    let n = usize::from(size);
    if n == 0 || n > 1024 || n >= rest.len() {
        return false;
    }
    let (needle, mut tail) = rest.split_at(n);
    let mut pi = vec![0usize; n];
    let mut j = 0;
    for i in 1..n {
        while j > 0 && needle[j] != needle[i] {
            j = pi[j - 1];
        }
        if needle[j] == needle[i] {
            j += 1;
        }
        pi[i] = j;
    }
    let mut index = 0;
    out.push(0.);
    while let Some((&width, more)) = tail.split_first() {
        let width = usize::from(width);
        if width > more.len() || index >= 50000 {
            return false;
        }
        let (row, remaining) = more.split_at(width);
        tail = remaining;
        j = 0;
        for c in row {
            while j > 0 && needle[j] != *c {
                j = pi[j - 1];
            }
            if needle[j] == *c {
                j += 1;
            }
            if j == n {
                out.push(f64::from(index));
                break;
            }
        }
        index += 1;
    }
    out[0] = f64::from(index);
    true
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn boundaries_and_repeated_prefix() {
        let mut out = vec![];
        assert!(rows(&[3, 1, 1, 2, 2, 1, 1, 1, 2, 4, 1, 1, 1, 2], &mut out));
        assert_eq!(out, [3., 2.]);
        assert!(!rows(&[1, 1, 2, 1], &mut vec![]));
    }
}
