//! Incremental HNSW over unit-length f32 embeddings. Node IDs are insertion
//! ordinals. Base and upper layers have separate compact adjacency arrays.
//! Search reuses a visited generation instead of clearing O(N) flags per query.
use std::cmp::{Ordering, Reverse};
use std::collections::BinaryHeap;
use std::mem::size_of;
use std::sync::Mutex;

#[inline]
fn dot(a: &[f32], b: &[f32]) -> f32 {
    // Independent lanes permit SIMD without fast-math or target-specific code.
    let mut lanes = [0.0f32; 8];
    let mut a = a.chunks_exact(lanes.len());
    let mut b = b.chunks_exact(lanes.len());
    for (x, y) in a.by_ref().zip(b.by_ref()) {
        for j in 0..8 {
            lanes[j] += x[j] * y[j];
        }
    }
    let tail = a.remainder().iter().zip(b.remainder()).map(|(x, y)| x * y);
    lanes.into_iter().chain(tail).sum()
}

#[derive(Clone, Copy)]
struct Hit {
    id: u32,
    score: f32,
}

impl Ord for Hit {
    fn cmp(&self, other: &Self) -> Ordering {
        self.score
            .total_cmp(&other.score)
            .then_with(|| other.id.cmp(&self.id))
    }
}
impl PartialOrd for Hit {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}
impl PartialEq for Hit {
    fn eq(&self, other: &Self) -> bool {
        self.cmp(other) == Ordering::Equal
    }
}
impl Eq for Hit {}

struct Graph {
    dim: usize,
    m: usize,
    vectors: Vec<f32>,
    // Each slot starts with the current degree followed by neighbor IDs.
    base: Vec<u32>,
    upper: Vec<u32>,
    offsets: Vec<usize>,
}

impl Graph {
    fn append(&mut self, vector: &[f32], level: usize) -> u32 {
        let id = u32::try_from(self.offsets.len()).expect("too many HNSW nodes");
        self.vectors.extend_from_slice(vector);
        self.offsets.push(self.upper.len());
        self.base.resize(self.base.len() + 2 * self.m + 1, 0);
        self.upper
            .resize(self.upper.len() + level * (self.m + 1), 0);
        id
    }

    #[inline]
    fn vector(&self, id: u32) -> &[f32] {
        let start = id as usize * self.dim;
        &self.vectors[start..start + self.dim]
    }

    #[inline]
    fn slot(&self, id: u32, level: usize) -> usize {
        if level == 0 {
            id as usize * (2 * self.m + 1)
        } else {
            self.offsets[id as usize] + (level - 1) * (self.m + 1)
        }
    }

    #[inline]
    fn neighbors(&self, id: u32, level: usize) -> &[u32] {
        let start = self.slot(id, level);
        let links = if level == 0 { &self.base } else { &self.upper };
        let count = links[start] as usize;
        &links[start + 1..start + 1 + count]
    }

    fn links_mut(&mut self, id: u32, level: usize) -> &mut [u32] {
        let start = self.slot(id, level);
        if level == 0 {
            &mut self.base[start..start + 1 + 2 * self.m]
        } else {
            &mut self.upper[start..start + 1 + self.m]
        }
    }

    fn replace(&mut self, id: u32, level: usize, chosen: &[u32]) {
        let dst = self.links_mut(id, level);
        dst[0] = chosen.len() as u32;
        dst[1..1 + chosen.len()].copy_from_slice(chosen);
    }

    #[inline]
    fn hit(&self, query: &[f32], id: u32) -> Hit {
        Hit {
            id,
            score: dot(query, self.vector(id)),
        }
    }

    fn greedy(&self, query: &[f32], mut current: Hit, level: usize) -> Hit {
        loop {
            let start = current.id;
            for &id in self.neighbors(start, level) {
                current = current.max(self.hit(query, id));
            }
            if current.id == start {
                return current;
            }
        }
    }

    // Nearest-first diversity rule. Reject a candidate when a previously
    // selected neighbor is closer to it than the center is.
    fn diversify(&self, pool: &[Hit], limit: usize, chosen: &mut Vec<u32>) {
        chosen.clear();
        for hit in pool {
            let point = self.vector(hit.id);
            if chosen
                .iter()
                .all(|&id| dot(point, self.vector(id)) <= hit.score)
            {
                chosen.push(hit.id);
                if chosen.len() == limit {
                    break;
                }
            }
        }
    }

    fn backlink(&mut self, from: u32, to: u32, level: usize, scratch: &mut Workspace) {
        let dst = self.links_mut(from, level);
        let next = dst[0] as usize + 1;
        if next < dst.len() {
            dst[next] = to;
            dst[0] += 1;
            return;
        }
        let limit = dst.len() - 1;
        let q = self.vector(from);
        scratch.sorted.clear();
        scratch.sorted.extend(
            self.neighbors(from, level)
                .iter()
                .chain([&to])
                .map(|&id| self.hit(q, id)),
        );
        scratch.sorted.sort_unstable_by(|a, b| b.cmp(a));
        self.diversify(&scratch.sorted, limit, &mut scratch.pruned);
        self.replace(from, level, &scratch.pruned);
    }
}

#[derive(Default)]
struct Workspace {
    generation: u32,
    visited: Vec<u32>,
    frontier: BinaryHeap<Hit>,
    best: BinaryHeap<Reverse<Hit>>,
    sorted: Vec<Hit>,
    pruned: Vec<u32>,
    chosen: Vec<u32>,
}

impl Workspace {
    fn explore(&mut self, graph: &Graph, query: &[f32], entry: Hit, level: usize, ef: usize) {
        self.generation = self.generation.wrapping_add(1);
        if self.generation == 0 {
            self.visited.fill(0);
            self.generation = 1;
        }
        self.visited[entry.id as usize] = self.generation;
        self.frontier.clear();
        self.best.clear();
        self.frontier.push(entry);
        self.best.push(Reverse(entry));
        while let Some(current) = self.frontier.pop() {
            if self.best.len() == ef && current < self.best.peek().unwrap().0 {
                break;
            }
            for &id in graph.neighbors(current.id, level) {
                let mark = &mut self.visited[id as usize];
                if *mark == self.generation {
                    continue;
                }
                *mark = self.generation;
                let next = graph.hit(query, id);
                if self.best.len() < ef {
                    self.best.push(Reverse(next));
                } else if next > self.best.peek().unwrap().0 {
                    *self.best.peek_mut().unwrap() = Reverse(next);
                } else {
                    continue;
                }
                self.frontier.push(next);
            }
        }
        self.sorted.clear();
        self.sorted.extend(self.best.drain().map(|h| h.0));
        self.sorted.sort_unstable_by(|a, b| b.cmp(a));
    }
}

/// HNSW index. One reusable per-index workspace keeps memory bounded, so
/// concurrent searches of the same instance are serialized.
pub struct Hnsw {
    graph: Graph,
    ef_construction: usize,
    entry: Option<(u32, usize)>,
    seed: u64,
    work: Mutex<Workspace>,
}

impl Hnsw {
    /// `capacity` is a reservation, not a limit. m must be at least 2.
    pub fn new(dim: usize, capacity: usize, m: usize, ef_construction: usize, seed: u64) -> Self {
        assert!(dim > 0 && m >= 2 && m <= u16::MAX as usize && capacity <= u32::MAX as usize);
        Self {
            graph: Graph {
                dim,
                m,
                vectors: Vec::with_capacity(capacity * dim),
                base: Vec::with_capacity(capacity * (2 * m + 1)),
                upper: Vec::with_capacity(capacity / (m - 1) * (m + 1)),
                offsets: Vec::with_capacity(capacity),
            },
            ef_construction: ef_construction.max(m),
            entry: None,
            seed,
            work: Mutex::new(Workspace {
                visited: Vec::with_capacity(capacity),
                ..Workspace::default()
            }),
        }
    }

    fn draw_level(&mut self) -> usize {
        // SplitMix64, with P(level >= l) approximately m^-l.
        self.seed = self.seed.wrapping_add(0x9E3779B97F4A7C15);
        let mut x = self.seed;
        x = (x ^ (x >> 30)).wrapping_mul(0xBF58476D1CE4E5B9);
        x = (x ^ (x >> 27)).wrapping_mul(0x94D049BB133111EB);
        x ^= x >> 31;
        let mut cutoff = u64::MAX / self.graph.m as u64;
        let mut level = 0;
        while x < cutoff {
            level += 1;
            cutoff /= self.graph.m as u64;
        }
        level
    }

    /// Append a finite unit vector. Search IDs follow this insertion order.
    pub fn insert(&mut self, vector: &[f32]) {
        assert_eq!(vector.len(), self.graph.dim);
        let level = self.draw_level();
        let graph = &mut self.graph;
        let id = graph.append(vector, level);
        let work = self.work.get_mut().unwrap();
        work.visited.push(0);
        let Some((root, height)) = self.entry else {
            self.entry = Some((id, level));
            return;
        };
        let mut entry = graph.hit(vector, root);
        for layer in (level + 1..=height).rev() {
            entry = graph.greedy(vector, entry, layer);
        }
        for layer in (0..=height.min(level)).rev() {
            work.explore(graph, vector, entry, layer, self.ef_construction);
            entry = work.sorted[0];
            graph.diversify(&work.sorted, graph.m, &mut work.chosen);
            graph.replace(id, layer, &work.chosen);
            for i in 0..work.chosen.len() {
                graph.backlink(work.chosen[i], id, layer, work);
            }
        }
        if level > height {
            self.entry = Some((id, level));
        }
    }

    /// Exact cosine for a previously inserted ordinal and a unit query.
    pub fn cosine(&self, id: usize, query: &[f32]) -> f32 {
        assert_eq!(query.len(), self.graph.dim);
        assert!(id < self.len());
        dot(query, self.graph.vector(id as u32))
    }

    /// Approximate cosine neighbors, highest similarity first. Ties favor
    /// earlier insertion among visited nodes. ef is raised to at least k.
    pub fn search(&self, query: &[f32], k: usize, ef: usize) -> Vec<(usize, f32)> {
        assert_eq!(query.len(), self.graph.dim);
        if k == 0 || self.is_empty() {
            return Vec::new();
        }
        let (root, height) = self.entry.unwrap();
        let mut entry = self.graph.hit(query, root);
        for layer in (1..=height).rev() {
            entry = self.graph.greedy(query, entry, layer);
        }
        let mut work = self.work.lock().unwrap();
        work.explore(&self.graph, query, entry, 0, ef.max(k));
        work.sorted
            .iter()
            .take(k)
            .map(|h| (h.id as usize, h.score))
            .collect()
    }

    pub fn len(&self) -> usize {
        self.graph.offsets.len()
    }
    pub fn is_empty(&self) -> bool {
        self.entry.is_none()
    }

    /// Reserved bytes of the index, including reusable work buffers. Excludes
    /// allocator overhead and caller-owned vectors/results.
    pub fn bytes(&self) -> usize {
        let g = &self.graph;
        let w = self.work.lock().unwrap();
        size_of::<Self>()
            + g.vectors.capacity() * size_of::<f32>()
            + g.offsets.capacity() * size_of::<usize>()
            + (g.base.capacity()
                + g.upper.capacity()
                + w.visited.capacity()
                + w.chosen.capacity()
                + w.pruned.capacity())
                * size_of::<u32>()
            + (w.frontier.capacity() + w.best.capacity() + w.sorted.capacity()) * size_of::<Hit>()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(dim: usize, state: &mut u64) -> Vec<f32> {
        let mut vector: Vec<f32> = (0..dim)
            .map(|_| {
                *state = state.wrapping_mul(6364136223846793005).wrapping_add(1);
                (*state >> 32) as i32 as f32 / i32::MAX as f32
            })
            .collect();
        let norm = vector.iter().map(|x| x * x).sum::<f32>().sqrt();
        for v in &mut vector {
            *v /= norm;
        }
        vector
    }

    #[test]
    fn unit_cosine_order_growth_and_empty_queries() {
        let mut h = Hnsw::new(3, 0, 4, 8, 0);
        let a = [1., 0., 0.];
        assert!(h.is_empty());
        assert!(h.search(&a, 2, 10).is_empty());
        let reserved = h.bytes();
        for v in [a, [0., 1., 0.], [-1., 0., 0.], [0., 0., 1.]] {
            h.insert(&v);
        }
        assert_eq!(h.len(), 4);
        assert_eq!(h.search(&a, 0, 1), vec![]);
        assert_eq!(
            h.search(&a, 40, 0),
            vec![(0, 1.), (1, 0.), (3, 0.), (2, -1.)]
        );
        assert!(h.bytes() > reserved);
        h.work.get_mut().unwrap().generation = u32::MAX;
        assert_eq!(h.search(&a, 2, 4), vec![(0, 1.), (1, 0.)]);
    }

    #[test]
    fn finite_graph_bounded_neighbors_and_independent_exact_oracle() {
        let mut rng = 13;
        let points: Vec<_> = (0..512).map(|_| sample(19, &mut rng)).collect();
        let mut h = Hnsw::new(19, 100, 8, 48, 100);
        for v in &points {
            h.insert(v);
        }
        let g = &h.graph;
        assert!(h.entry.unwrap().1 > 0);
        for id in 0..points.len() {
            let end = g.offsets.get(id + 1).copied().unwrap_or(g.upper.len());
            let height = (end - g.offsets[id]) / (g.m + 1);
            for layer in 0..=height {
                let row = g.neighbors(id as u32, layer);
                assert!(row.len() <= if layer == 0 { 2 * g.m } else { g.m });
                for (i, &neighbor) in row.iter().enumerate() {
                    assert_ne!(neighbor as usize, id);
                    assert!((neighbor as usize) < points.len());
                    assert!(!row[..i].contains(&neighbor));
                }
            }
        }
        let mut hits = 0;
        for _ in 0..24 {
            let q = sample(19, &mut rng);
            let mut truth: Vec<(usize, f32)> = points
                .iter()
                .enumerate()
                .map(|(i, v)| {
                    let cosine = v.iter().zip(&q).map(|(x, y)| x * y).sum();
                    (i, cosine)
                })
                .collect();
            truth.sort_unstable_by(|a, b| b.1.total_cmp(&a.1));
            let got = h.search(&q, 10, 64);
            assert_eq!(got.len(), 10);
            assert!(got.windows(2).all(|w| w[0].1 >= w[1].1));
            for (i, score) in got {
                let rank = truth.iter().position(|(j, _)| i == *j).unwrap();
                assert!((truth[rank].1 - score).abs() < 1e-5);
                hits += usize::from(rank < 10);
            }
        }
        assert!(hits >= 225, "{hits}/240");
    }

    #[test]
    fn reproducibility_for_multiple_layers() {
        let mut rng = 22;
        let mut a = Hnsw::new(16, 80, 3, 12, 42);
        let mut b = Hnsw::new(16, 0, 3, 12, 42);
        for _ in 0..80 {
            let x = sample(16, &mut rng);
            a.insert(&x);
            b.insert(&x);
        }
        assert_eq!(a.graph.base, b.graph.base);
        assert_eq!(a.graph.upper, b.graph.upper);
        let x = sample(16, &mut rng);
        assert_eq!(a.search(&x, 12, 24), b.search(&x, 12, 24));
    }
}
