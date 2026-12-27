use std::cell::RefCell;

const MAX_NODES: usize = 50_000;
const MAX_EXACT_TOKENS: f64 = 9_007_199_254_740_991.0;
const PROTECTED: u8 = 1;
const BALANCED_BEFORE: u8 = 2;
const BALANCED_AFTER: u8 = 4;
const CHECKPOINT: u8 = 8;
const RESULT_HEADER_FIELDS: usize = 7;

#[derive(Default)]
struct Group {
    start: usize,
    end: usize,
    tokens: f64,
    checkpoints: f64,
    fixed: bool,
}

#[derive(Default)]
struct Layout {
    // Input pairs are [tokens, flags]. Positions stay in JS's original array.
    input: Vec<f64>,
    groups: Vec<Group>,
    totals: [f64; 4],
    result: Vec<f64>,
}

thread_local! {
    static LAYOUT: RefCell<Layout> = RefCell::new(Layout::default());
}

#[unsafe(no_mangle)]
pub extern "C" fn working_abi_version() -> u32 {
    1
}

#[unsafe(no_mangle)]
pub extern "C" fn working_input(count: usize) -> *mut f64 {
    if !(1..=MAX_NODES).contains(&count) {
        return std::ptr::null_mut();
    }
    LAYOUT.with_borrow_mut(|layout| {
        layout.input.resize(count * 2, 0.0);
        layout.input.as_mut_ptr()
    })
}

// Group exactly as the planner's fallback does. Each open, unbalanced
// remainder stays fixed. Arithmetic across groups is exact for bounded integers.
#[unsafe(no_mangle)]
pub extern "C" fn working_prepare() -> u32 {
    LAYOUT.with_borrow_mut(|layout| {
        layout.groups.clear();
        layout.totals = [0.0; 4];
        let mut open: Option<Group> = None;
        let count = layout.input.len() / 2;
        for (index, node) in layout.input.chunks_exact(2).enumerate() {
            let (tokens, flags) = (node[0], node[1] as u8);
            let checkpoint = if flags & CHECKPOINT != 0 { tokens } else { 0.0 };
            let orphan = open.is_none() && flags & BALANCED_BEFORE == 0;
            let group = open.get_or_insert_with(|| Group {
                start: index,
                ..Group::default()
            });
            group.end = index;
            group.tokens += tokens;
            group.checkpoints += checkpoint;
            group.fixed |= orphan || flags & PROTECTED != 0;
            layout.totals[0] += tokens;
            layout.totals[1] += checkpoint;

            let closes_group = flags & BALANCED_AFTER != 0;
            let unfinished = index + 1 == count && !closes_group;
            if orphan || closes_group || unfinished {
                let mut group = open.take().expect("current group exists");
                group.fixed |= unfinished;
                if group.fixed {
                    layout.totals[2] += group.tokens;
                    layout.totals[3] += group.checkpoints;
                }
                layout.groups.push(group);
            }
        }
        u32::from(layout.totals[0] <= MAX_EXACT_TOKENS)
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn working_spans(recent_budget: f64) -> usize {
    LAYOUT.with_borrow_mut(|layout| {
        let mut cutoff = layout.groups.len();
        let mut recent = 0.0;
        let mut recent_checkpoints = 0.0;
        for group in layout.groups.iter().rev() {
            if !group.fixed {
                if recent + group.tokens > recent_budget {
                    break;
                }
                recent += group.tokens;
                recent_checkpoints += group.checkpoints;
            }
            cutoff -= 1;
        }

        let [surface, checkpoints, fixed, fixed_checkpoints] = layout.totals;
        layout.result.clear();
        layout.result.extend_from_slice(&[
            surface,
            checkpoints,
            fixed,
            fixed_checkpoints,
            recent,
            recent_checkpoints,
            surface - fixed - recent,
        ]);

        // Records are [first node position, last node position, tokens, checkpoints].
        let mut current: Option<[f64; 4]> = None;
        for group in &layout.groups[..cutoff] {
            if group.fixed {
                if let Some(span) = current.take() {
                    layout.result.extend_from_slice(&span);
                }
                continue;
            }
            let span = current.get_or_insert([group.start as f64, 0.0, 0.0, 0.0]);
            span[1] = group.end as f64;
            span[2] += group.tokens;
            span[3] += group.checkpoints;
        }
        if let Some(span) = current {
            layout.result.extend_from_slice(&span);
        }
        (layout.result.len() - RESULT_HEADER_FIELDS) / 4
    })
}

#[unsafe(no_mangle)]
pub extern "C" fn working_result() -> *const f64 {
    LAYOUT.with_borrow(|layout| layout.result.as_ptr())
}

mod budget;
mod context;
mod manifest;
mod order;

mod pricing;
mod search;
