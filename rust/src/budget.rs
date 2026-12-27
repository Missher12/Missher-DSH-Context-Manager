// Budget and cache decisions never read the local clock or contact providers.
pub(crate) fn headroom(d: &[f64], out: &mut Vec<f64>) -> bool {
    let &[window, admission, growth, incoming] = d else {
        return false;
    };
    if !d.iter().all(|x| x.is_finite() && *x >= 0.) || window == 0. || admission == 0. {
        return false;
    }
    let typical = if growth > 0. {
        growth
    } else {
        (window * 0.005).floor().max(1024.)
    };
    let margin = (incoming.min(window) * 0.05)
        .ceil()
        .min((window * 0.02).floor());
    let need = ((typical + margin) * 1.25).ceil();
    let limit = (admission.floor() - 1.).max(0.);
    let required = need.max((admission * 0.05).floor().min(2048.));
    if !required.is_finite() {
        return false;
    }
    out.extend([required, limit, margin]);
    true
}
pub(crate) fn economics(d: &[f64], out: &mut Vec<f64>) -> bool {
    let &[
        hits,
        misses,
        samples,
        s_hits,
        s_misses,
        output,
        price_in,
        price_cache,
        price_out,
        tokens,
        retained,
        gain,
        horizon,
    ] = d
    else {
        return false;
    };
    if !d.iter().all(|x| x.is_finite() && *x >= 0.)
        || samples < 2.
        || hits + misses <= 0.
        || s_hits + s_misses <= 0.
        || output <= 0.
    {
        return false;
    }
    let hit = hits / (hits + misses);
    let summary_hit = s_hits / (s_hits + s_misses);
    let rate = |x: f64| price_in * (1. - x) + price_cache * x;
    let summary = tokens * rate(summary_hit) + output * price_out;
    let lost = (retained * hit).min(hits / samples) * (price_in - price_cache).max(0.);
    let saving = gain * rate(hit);
    out.extend([
        hit,
        summary_hit,
        summary / 1e6,
        lost / 1e6,
        saving * horizon / 1e6,
    ]);
    for n in [1., 5., 20.] {
        out.push((saving * n - summary - lost) / 1e6)
    }
    out.iter().all(|x| x.is_finite())
}
// Bound the result to a complete span, after all reserves and framing.
pub(crate) fn allowance(d: &[f64], out: &mut Vec<f64>) -> bool {
    let &[
        upper,
        remaining,
        framing,
        checkpoint_available,
        summary,
        tokens,
        total,
    ] = d
    else {
        return false;
    };
    if !d.iter().all(|x| x.is_finite()) || remaining < 0. {
        return false;
    }
    let room = upper - remaining - framing;
    let cap = summary
        .min(room)
        .min(tokens * 0.5)
        .min(checkpoint_available - framing)
        .floor();
    let gain = (total * 0.005).clamp(128., 1024.);
    out.push(if cap >= 256. && tokens - cap - framing >= gain {
        cap
    } else {
        -1.
    });
    true
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn headroom_preserves_overflow() {
        let mut o = vec![];
        assert!(headroom(&[200000., 158000., 160000., 0.], &mut o));
        assert_eq!(o, [200000., 157999., 0.])
    }
    #[test]
    fn missing_cost() {
        assert!(!economics(&[0.; 13], &mut vec![]))
    }
    #[test]
    fn insufficient_room() {
        let mut o = vec![];
        assert!(allowance(
            &[1000., 990., 128., 850., 512., 2000., 3000.],
            &mut o
        ));
        assert_eq!(o, [-1.])
    }
}
