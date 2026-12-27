// The JS adapter supplies provider policy and the historical tariff. This fold
// owns coverage, pricing and issue ordering. Do not turn missing data into zero.
const WIDTH: usize = 12;
const MISSING: u8 = 1;
const OVERLAP: u8 = 2;
const ROUTE: u8 = 3;
const WRITE: u8 = 4;
const PERIOD: u8 = 5;
const PRICE: u8 = 6;

pub fn price_groups(input: &[f64], out: &mut Vec<f64>) -> bool {
    if input.is_empty() || input.len() % WIDTH != 0 {
        return false;
    }
    let mut cost = [0.; 2];
    let mut count = 0;
    let mut crossed = false;
    let mut seen = 0u8;
    out.extend([0.; 4]);
    let mut issue = |code: u8| {
        let flag = 1u8 << code;
        if seen & flag == 0 {
            out.push(f64::from(code));
            seen |= flag;
        }
    };
    for row in input.chunks_exact(WIDTH) {
        if !row.iter().all(|v| v.is_finite() && *v >= 0.)
            || row[..9]
                .iter()
                .any(|v| v.fract() != 0. || *v > 9007199254740991.)
            || row[0] > 127.
            || row[1] > 2.
        {
            return false;
        }
        let flags = row[0] as u8;
        let period = row[1] as usize;
        let [attempts, absent, reported, uncached, hit, write, output] =
            <[f64; 7]>::try_from(&row[2..9]).unwrap();
        let missing = absent > 0. || flags & 1 != 0;
        if missing {
            issue(MISSING);
        }
        if flags & 2 != 0 {
            if attempts > 0. {
                issue(OVERLAP);
            }
            continue;
        }
        if flags & 4 == 0 {
            issue(ROUTE);
            continue;
        }
        if write > 0. || flags & 8 != 0 {
            issue(WRITE);
        }
        let usage = missing || uncached + hit + write + output > 0.;
        if flags & 16 == 0 {
            if usage {
                issue(if period == 2 {
                    PERIOD
                } else if flags & 32 != 0 {
                    PRICE
                } else {
                    ROUTE
                });
            }
            continue;
        }
        if absent == attempts || reported == 0. {
            continue;
        }
        if period == 2 {
            if usage {
                issue(PERIOD);
            }
            continue;
        }
        cost[period] += (hit * row[9] + uncached * row[10] + output * row[11]) / 1_000_000.;
        if !cost[period].is_finite() {
            return false;
        }
        count += 1;
        crossed |= flags & 64 != 0;
    }
    out[..4].copy_from_slice(&[
        cost[0],
        cost[1],
        f64::from(count),
        f64::from(u8::from(crossed)),
    ]);
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn prices_and_coverage() {
        let mut rows = vec![84., 0., 1., 0., 3., 50., 100., 0., 25., 1., 2., 4.];
        rows.extend([20., 1., 1., 0., 3., 50., 100., 0., 25., 0.5, 1., 2.]);
        rows.extend([0., 0., 1., 1., 0., 0., 0., 0., 0., 0., 0., 0.]);
        rows.extend([5., 2., 1., 0., 3., 1., 0., 0., 0., 0., 0., 0.]);
        let mut out = vec![];
        assert!(price_groups(&rows, &mut out));
        assert_eq!(out, [0.0003, 0.00015, 2., 1., 1., 3., 5.]);
    }
    #[test]
    fn invalid_batches_fall_back() {
        let mut bad = vec![1.; WIDTH];
        bad[5] = f64::NAN;
        assert!(!price_groups(&bad, &mut vec![]));
        assert!(!price_groups(&[0.; 11], &mut vec![]));
    }
}
