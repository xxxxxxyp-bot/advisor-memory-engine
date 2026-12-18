//! Sparse postings, dense + lexical candidate fusion and small residual ranker.
//! Scope filtering and permissions are the caller's job, before indexing.
use crate::hnsw::Hnsw;
use serde::{Deserialize, Serialize};
use std::{cmp::Reverse, collections::BinaryHeap};
#[derive(Default)]
pub struct Sparse {
    postings: Vec<Vec<(u32, u32)>>,
    lengths: Vec<u32>,
    total: usize,
}
fn counts(query: &[u32]) -> Vec<(u32, u32)> {
    let mut keys = query.to_vec();
    keys.sort_unstable();
    let mut pairs: Vec<(u32, u32)> = Vec::new();
    for k in keys {
        match pairs.last_mut() {
            Some((last, n)) if *last == k => *n += 1,
            _ => pairs.push((k, 1)),
        }
    }
    pairs
}
impl Sparse {
    /// Token ids must be dense dictionary ordinals from the trusted tokenizer.
    pub fn insert(&mut self, tokens: &[u32]) {
        let id = u32::try_from(self.lengths.len()).unwrap();
        let len = tokens.len().max(1);
        self.total += len;
        self.lengths.push(u32::try_from(len).unwrap());
        for (tok, f) in counts(tokens) {
            let t = tok as usize;
            if self.postings.len() <= t {
                self.postings.resize_with(t + 1, Vec::new);
            }
            self.postings[t].push((id, f));
        }
    }
    pub fn bytes(&self) -> usize {
        self.postings
            .iter()
            .map(|p| p.capacity() * 8)
            .sum::<usize>()
            + self.lengths.capacity() * 4
            + self.postings.capacity() * std::mem::size_of::<Vec<(u32, u32)>>()
    }
    pub fn score(&self, query: &[u32], out: &mut Vec<f32>) {
        let n = self.lengths.len();
        out.clear();
        out.resize(n, 0.);
        if n == 0 {
            return;
        }
        let avg = self.total as f32 / n as f32;
        for (tok, count) in counts(query) {
            if let Some(row) = self.postings.get(tok as usize) {
                let w = (((n + 1) as f32 / (row.len() as f32 + 0.5)).ln() + 1.)
                    * (1. + (count as f32).ln_1p())
                    * 2.5;
                for &(id, tf) in row {
                    let i = id as usize;
                    let f = tf as f32;
                    out[i] += w * f / (f + 1.5 * (0.25 + 0.75 * self.lengths[i] as f32 / avg))
                }
            }
        }
    }
}
/// Positive lexical matches only. Arbitrary zero-score fillers are not hits.
pub fn top(scores: &[f32], k: usize) -> Vec<usize> {
    let mut h = BinaryHeap::with_capacity(k + 1);
    if k == 0 {
        return vec![];
    }
    for (i, &x) in scores.iter().enumerate() {
        if x <= 0. {
            continue;
        }
        let key = (x.to_bits(), Reverse(i));
        if h.len() < k {
            h.push(Reverse(key));
        } else if key > h.peek().unwrap().0 {
            *h.peek_mut().unwrap() = Reverse(key);
        }
    }
    h.into_sorted_vec()
        .into_iter()
        .map(|Reverse((_, Reverse(i)))| i)
        .collect()
}
pub fn dot(a: &[f32], b: &[f32]) -> f32 {
    assert_eq!(a.len(), b.len());
    let mut lanes = [0f32; 8];
    for (i, (x, y)) in a.iter().zip(b).enumerate() {
        lanes[i % 8] += x * y
    }
    lanes.iter().sum()
}
pub struct Case<'a> {
    pub embedding: &'a [f32],
    pub criterion: usize,
    pub paper: usize,
}
/// One vote at most per paper. The caller supplies only eligible earlier cases.
pub fn expand(q: &[f32], history: &[Case<'_>], k: usize) -> Vec<(usize, f32)> {
    let mut sims: Vec<_> = history.iter().map(|h| (dot(q, h.embedding), h)).collect();
    sims.sort_by(|a, b| b.0.total_cmp(&a.0));
    let mut papers = vec![];
    let mut votes = Vec::new();
    for (_, case) in sims {
        if papers.len() >= k {
            break;
        }
        if papers.contains(&case.paper) {
            continue;
        }
        papers.push(case.paper);
        votes.push((case.criterion, 1. / (papers.len() as f32).sqrt()))
    }
    votes
}
#[derive(Serialize, Deserialize, Clone, Copy, Debug)]
pub struct Candidate {
    pub id: usize,
    pub x: [f32; 4],
}
impl Candidate {
    pub fn hybrid(&self) -> f32 {
        self.x[0] + self.x[1]
    }
    pub fn graph(&self) -> f32 {
        self.hybrid() + self.x[2]
    }
}
/// Standardize over a fixed deterministic sample of the *entire* eligible
/// index, never over a list selected by the labels or the query.
pub fn fuse(
    index: &Hnsw,
    q: &[f32],
    bm: &[f32],
    groups: &[usize],
    seeds: &[usize],
    votes: &[(usize, f32)],
) -> Vec<Candidate> {
    let n = index.len();
    assert_eq!(n, bm.len());
    assert_eq!(n, groups.len());
    if n == 0 {
        return Vec::new();
    }
    let samples = n.min(256);
    let mut sum = [0f64; 2];
    let mut square = [0f64; 2];
    for i in 0..samples {
        let j = (2 * i + 1) * n / (2 * samples);
        for (t, x) in [bm[j], index.cosine(j, q)].into_iter().enumerate() {
            sum[t] += x as f64;
            square[t] += (x as f64).powi(2);
        }
    }
    let mean = sum.map(|a| a / samples as f64);
    let norm = |i: usize, v: f32| {
        ((v as f64 - mean[i])
            / (square[i] / samples as f64 - mean[i].powi(2))
                .max(1e-12)
                .sqrt()) as f32
    };
    let mut ids = seeds.to_vec();
    ids.extend(votes.iter().map(|v| v.0));
    ids.sort_unstable();
    ids.dedup();
    ids.into_iter()
        .map(|id| {
            let mut graph = 0.;
            let mut related = 0.;
            for &(target, v) in votes {
                if id == target {
                    graph += v
                }
                if groups[id] == groups[target] {
                    related += v
                }
            }
            Candidate {
                id,
                x: [
                    norm(0, bm[id]),
                    norm(1, index.cosine(id, q)),
                    graph,
                    related,
                ],
            }
        })
        .collect()
}
#[derive(Deserialize)]
pub struct Mlp {
    pub w: [[f32; 4]; 8],
    pub bias: [f32; 8],
    pub out: [f32; 8],
}
impl Mlp {
    pub fn predict(&self, c: &Candidate) -> f32 {
        let mut y = c.graph();
        for j in 0..8 {
            y += self.out[j] * (self.bias[j] + dot(&self.w[j], &c.x)).tanh()
        }
        y
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn sparse_ties() {
        let mut index = Sparse::default();
        let mut scores = vec![];
        for d in [vec![1, 1], vec![1, 2], vec![3], vec![1, 1]] {
            index.insert(&d)
        }
        index.score(&[1, 1], &mut scores);
        assert_eq!(top(&scores, 4), [0, 3, 1]);
        assert_eq!(top(&scores, 1), [0]);
        index.score(&[12], &mut scores);
        assert!(top(&scores, 3).is_empty());
    }
    #[test]
    fn graph_can_add_but_not_duplicate() {
        let mut h = Hnsw::new(2, 2, 2, 8, 7);
        h.insert(&[0., 1.]);
        h.insert(&[1., 0.]);
        let q = [1., 0.];
        let c = Case {
            embedding: &q,
            criterion: 1,
            paper: 7,
        };
        let c2 = Case {
            embedding: &q,
            criterion: 0,
            paper: 7,
        };
        let votes = expand(&q, &[c, c2], 8);
        assert_eq!(votes, vec![(1, 1.)]);
        let got = fuse(&h, &q, &[0., 0.], &[1, 1], &[0, 0], &votes);
        assert_eq!(got.len(), 2);
        assert_eq!(got[1].graph(), 2.);
    }
}
