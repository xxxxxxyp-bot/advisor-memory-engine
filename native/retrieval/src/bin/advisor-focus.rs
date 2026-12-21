// Prioritize existing annotations only. No annotations, page numbers, names,
// verdicts or manuscript text cross the process boundary.
use serde::{Deserialize, Serialize};
use std::{collections::HashSet, io};

#[derive(Deserialize)]
struct Input {
    v: u8,
    #[serde(default)]
    rows: Vec<Row>,
    #[serde(default)]
    adaptive: bool,
    #[serde(default)]
    n: usize,
    #[serde(default)]
    priority: Vec<Priority>,
}

#[derive(Deserialize, Default)]
struct Row {
    lane: u32,
    topic: u32,
    terms: Vec<u32>,
    refs: Vec<u32>,
    value: i32,
    confidence: i32,
    cost: i32,
    must: bool,
    represent: bool,
    repetitive: bool,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
struct Pick {
    index: usize,
    base: i32,
    score: i32,
    overlap: i32,
    first: bool,
    adaptive: bool,
}

// Sorted unique term IDs. Use integer comparisons in both implementations.
fn shared(a: &[u32], b: &[u32]) -> usize {
    let (mut i, mut j, mut count) = (0, 0, 0);
    while i < a.len() && j < b.len() {
        match a[i].cmp(&b[j]) {
            std::cmp::Ordering::Less => i += 1,
            std::cmp::Ordering::Greater => j += 1,
            std::cmp::Ordering::Equal => {
                count += 1;
                i += 1;
                j += 1;
            }
        }
    }
    count
}

fn penalty(a: &Row, b: &Row) -> i32 {
    if a.topic == b.topic && a.repetitive && b.repetitive {
        return 28;
    }
    let n = shared(&a.terms, &b.terms);
    let total = a.terms.len() + b.terms.len();
    if n >= 3 && n * 10 >= total * 4 {
        return 25;
    }
    if a.topic == b.topic && n >= 2 && n * 10 >= total * 2 {
        if shared(&a.refs, &b.refs) > 0 {
            return 15;
        }
        return 8;
    }
    0
}

fn rank(rows: &[Row], adaptive_mode: bool) -> Vec<Pick> {
    let mut picks = Vec::with_capacity(rows.len());
    let mut used = vec![false; rows.len()];
    let mut lanes = HashSet::new();
    let mut topics = HashSet::new();
    let mut overlap = vec![0; rows.len()];
    while picks.len() < rows.len() {
        let mut best = None;
        for (i, r) in rows.iter().enumerate() {
            if used[i] {
                continue;
            }
            let base = r.value + r.confidence - r.cost;
            let first = !topics.contains(&r.topic);
            let score =
                base + if lanes.contains(&r.lane) { 0 } else { 6 } + if first { 4 } else { 0 }
                    - overlap[i];
            let key = (r.must, score);
            if best.as_ref().is_none_or(|(k, _)| key > *k) {
                let adaptive = r.must || score >= 61 || (r.represent && first && overlap[i] == 0);
                best = Some((
                    key,
                    Pick {
                        index: i,
                        base,
                        score,
                        overlap: overlap[i],
                        first,
                        adaptive,
                    },
                ));
            }
        }
        let pick = best.expect("unranked row").1;
        let idx = pick.index;
        used[idx] = true;
        if adaptive_mode && !pick.adaptive {
            picks.push(pick);
            continue;
        }
        lanes.insert(rows[idx].lane);
        topics.insert(rows[idx].topic);
        for (i, r) in rows.iter().enumerate() {
            if !used[i] {
                overlap[i] = overlap[i].max(penalty(&rows[idx], r));
            }
        }
        picks.push(pick);
    }
    picks
}

#[derive(Deserialize)]
struct Priority {
    score: i32,
    signal: u8,
    keep: bool,
}
fn moves(rows: &[Priority], n: usize) -> Vec<[usize; 2]> {
    let mut result = Vec::new();
    let mut used = HashSet::new();
    for _ in 0..(n / 6).min(2) {
        let mut best = 0;
        let mut pair = None;
        for i in n.saturating_sub(4)..n {
            let a = &rows[i];
            if a.keep || a.signal != 0 || used.contains(&i) {
                continue;
            }
            for (k, b) in rows.iter().enumerate().skip(n) {
                if b.keep || b.signal == 0 || used.contains(&k) {
                    continue;
                }
                let gain = b.score + i32::from(b.signal) - a.score;
                if gain > best {
                    best = gain;
                    pair = Some([i, k]);
                }
            }
        }
        let Some(change) = pair else { break };
        used.extend(change);
        result.push(change);
    }
    result
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let req: Input = serde_json::from_reader(io::stdin().lock())?;
    if req.v == 2 {
        if req.n > req.priority.len()
            || req
                .priority
                .iter()
                .any(|r| r.signal > 18 || !(-5000..=5000).contains(&r.score))
        {
            return Err("invalid priority input".into());
        }
        return Ok(serde_json::to_writer(
            io::stdout().lock(),
            &serde_json::json!({"v":2,"moves":moves(&req.priority,req.n)}),
        )?);
    }
    if req.v != 1
        || req.rows.iter().any(|r| {
            !(-1000..=1000).contains(&r.value)
                || !(-1000..=1000).contains(&r.confidence)
                || !(-1000..=1000).contains(&r.cost)
                || [&r.terms, &r.refs]
                    .iter()
                    .any(|v| v.windows(2).any(|p| p[0] >= p[1]))
        })
    {
        return Err("invalid focus input".into());
    }
    let picks = rank(&req.rows, req.adaptive);
    serde_json::to_writer(
        io::stdout().lock(),
        &serde_json::json!({"v":1,"picks":picks}),
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(value: i32, topic: u32) -> Row {
        Row {
            value,
            topic,
            ..Default::default()
        }
    }
    #[test]
    fn protects_low_score_and_keeps_every_id() {
        let picks = rank(
            &[
                row(80, 1),
                Row {
                    must: true,
                    ..row(1, 2)
                },
                row(64, 3),
            ],
            true,
        );
        assert_eq!(
            picks.iter().map(|p| p.index).collect::<Vec<_>>(),
            vec![1, 0, 2]
        );
        assert!(picks.iter().all(|p| p.adaptive));
        assert!(rank(&[], true).is_empty());
    }
    #[test]
    fn repeated_edits_yield_to_independent_evidence() {
        let make = || Row {
            terms: vec![1, 2, 3, 4],
            ..row(73, 1)
        };
        let picks = rank(&[make(), make(), row(62, 2)], true);
        assert_eq!(
            picks.iter().map(|p| p.index).collect::<Vec<_>>(),
            vec![0, 2, 1]
        );
        assert_eq!(picks[2].overlap, 25);
        assert!(!picks[2].adaptive);
    }
    #[test]
    fn one_representative_is_not_group_approval() {
        let make = || Row {
            represent: true,
            repetitive: true,
            ..row(22, 2)
        };
        let picks = rank(&[make(), make(), row(20, 3)], true);
        assert_eq!(picks.iter().filter(|x| x.adaptive).count(), 1);
        assert_eq!(picks[0].index, 0);
    }
}
