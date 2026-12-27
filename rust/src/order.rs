// Numeric metadata only. Equal (tokens, seq) rows are ordered by the host's
// locale-aware id comparator later, so no user text crosses this boundary.
pub fn order(data: &[f64], size: bool, out: &mut Vec<f64>) -> bool {
    if data.len() % 2 != 0
        || data.len() > 100000
        || !data
            .iter()
            .all(|n| n.is_finite() && *n >= 0. && n.fract() == 0.)
    {
        return false;
    }
    let mut indices: Vec<usize> = (0..data.len() / 2).collect();
    if size {
        indices.sort_unstable_by(|a, b| {
            data[b * 2 + 1]
                .total_cmp(&data[a * 2 + 1])
                .then_with(|| data[b * 2].total_cmp(&data[a * 2]))
        })
    } else {
        indices.sort_unstable_by(|a, b| data[a * 2].total_cmp(&data[b * 2]))
    }
    out.extend(indices.into_iter().map(|n| n as f64));
    true
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stable_position() {
        let mut o = vec![];
        assert!(order(&[2., 3., 3., 4., 4., 4., 1., 1.], true, &mut o));
        assert_eq!(o, [2., 1., 0., 3.])
    }
    #[test]
    fn bad_index() {
        assert!(!order(&[0., f64::NAN], false, &mut vec![]))
    }
}
