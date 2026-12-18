//! One visible manuscript and one batch of questions per invocation.
//! Term IDs and document positions are local to this batch. The caller
//! retains all text, reference labels and the pinned original citations.
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io;
use std::process::ExitCode;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    v: u8,
    docs: Vec<Document>,
    rows: Vec<Query>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Document {
    len: usize,
    terms: Vec<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Query {
    // term id, field weight, lexical class
    terms: Vec<(usize, u8, usize)>,
    pinned: Vec<usize>,
}

#[derive(Serialize)]
struct Response {
    v: u8,
    hits: Vec<Vec<usize>>,
}

struct Index {
    postings: HashMap<usize, Vec<(usize, usize)>>,
    norm: Vec<f64>,
}

#[derive(Default)]
struct Score {
    value: f64,
    useful: usize,
    specific: bool,
}

impl Index {
    fn build(docs: &[Document]) -> Self {
        let mut postings: HashMap<usize, Vec<(usize, usize)>> = HashMap::new();
        let mut total = 0.0;
        for (i, doc) in docs.iter().enumerate() {
            total += doc.len.max(1) as f64;
            for &id in &doc.terms {
                let posting = postings.entry(id).or_default();
                match posting.last_mut() {
                    Some((last, count)) if *last == i => *count += 1,
                    _ => posting.push((i, 1)),
                }
            }
        }
        let avg = total / docs.len().max(1) as f64;
        let norm = docs
            .iter()
            .map(|d| 1.2 * (0.35 + 0.65 * d.len as f64 / avg))
            .collect();
        Self { postings, norm }
    }

    fn search(&self, query: &Query) -> Option<Vec<usize>> {
        let n = self.norm.len();
        let exclude: HashSet<_> = query.pinned.iter().copied().collect();
        let mut scores: HashMap<usize, Score> = HashMap::new();
        for &(term, weight, class) in &query.terms {
            let boost = *[0.3, 1.0, 1.8, 2.5].get(class)?;
            let Some(postings) = self.postings.get(&term) else {
                continue;
            };
            let df = postings.len();
            let idf = (1.0 + ((n - df) as f64 + 0.5) / (df as f64 + 0.5)).ln();
            for &(i, count) in postings {
                if exclude.contains(&i) {
                    continue;
                }
                let tf = count as f64;
                let score = scores.entry(i).or_default();
                score.value += weight as f64 * boost * idf * tf * 2.2 / (tf + self.norm[i]);
                if class > 0 && df * 4 <= n + 2 {
                    score.useful += 1;
                }
                // One wrapped word may occupy two adjacent blocks.
                score.specific |= class == 3
                    || class == 2 && df * 2 <= n + 1
                    || class == 1 && (df <= 2 || df * 50 <= n);
            }
        }
        let mut ranked: Vec<_> = scores
            .into_iter()
            .filter(|(_, s)| s.specific || s.useful >= 2)
            .map(|(i, s)| (i, (s.value * 1_000_000.0).round() as u64))
            .collect();
        ranked.sort_unstable_by_key(|&(i, score)| (std::cmp::Reverse(score), i));
        // Select the high-scoring band, preserving ties and all matches
        // above the relative cutoff rather than imposing a result count.
        let floor = ranked
            .first()
            .map_or(0.0, |&(_, score)| score as f64 * 0.72);
        Some(
            ranked
                .into_iter()
                .take_while(|&(_, score)| score as f64 >= floor)
                .map(|(i, _)| i)
                .collect(),
        )
    }
}

fn main() -> ExitCode {
    let Ok(Request { v: 1, docs, rows }) = serde_json::from_reader(io::stdin().lock()) else {
        return ExitCode::FAILURE;
    };
    let index = Index::build(&docs);
    let Some(hits) = rows
        .iter()
        .map(|r| index.search(r))
        .collect::<Option<Vec<_>>>()
    else {
        return ExitCode::FAILURE;
    };
    if serde_json::to_writer(io::stdout().lock(), &Response { v: 1, hits }).is_ok() {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn score_distinctive_matches_only_and_exclude_pinned_from_cutoff() {
        let docs = [
            vec![0, 1, 2],
            vec![0, 1],
            vec![0, 1],
            vec![0],
            vec![0],
            vec![0],
        ]
        .map(|terms| Document { len: 4, terms });
        let index = Index::build(&docs);
        let mut q = Query {
            terms: vec![(0, 10, 1)],
            pinned: vec![],
        };
        assert_eq!(index.search(&q), Some(vec![]));
        q.terms.extend([(1, 14, 2), (2, 14, 3)]);
        assert_eq!(index.search(&q), Some(vec![0]));
        q.pinned.push(0);
        assert_eq!(index.search(&q), Some(vec![1, 2]));
    }

    #[test]
    fn symbol_ties_are_unbounded_and_in_manuscript_order() {
        let docs: Vec<_> = (0..300)
            .map(|_| Document {
                len: 1,
                terms: vec![0],
            })
            .collect();
        let q = Query {
            terms: vec![(0, 10, 3)],
            pinned: vec![],
        };
        assert_eq!(
            Index::build(&docs).search(&q),
            Some((0..docs.len()).collect())
        );
    }
}
