//! Local, single-archive BM25 worker. Only the parent owns card IDs, authorization,
//! priorities and evidence. JSONL is on stdin/stdout, never in files or argv.
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::{self, BufRead, Write};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    v: u8,
    id: u64,
    // Node lowercases both fields using the host's Unicode tables.
    texts: Option<Vec<String>>,
    stopwords: Option<HashSet<String>>,
    query: String,
}

#[derive(Serialize)]
struct Reply {
    v: u8,
    id: u64,
    scores: Vec<f64>,
}

// Preserve the JS tokenizer's summation order: all ASCII terms, then Han
// singletons/overlapping bigrams. Borrow every term from this request.
fn terms<'a>(text: &'a str, stop: &HashSet<String>) -> Vec<&'a str> {
    let mut result: Vec<_> = text
        .split(|c: char| !c.is_ascii_lowercase() && !c.is_ascii_digit())
        .filter(|s| s.len() >= 3 && !stop.contains(*s))
        .collect();
    for run in text.split(|c: char| !('\u{4e00}'..='\u{9fff}').contains(&c)) {
        // This exact block contains only three-byte UTF-8 code points.
        if run.len() == 3 {
            result.push(run);
        } else if run.len() >= 6 {
            for offset in (0..=run.len() - 6).step_by(3) {
                result.push(&run[offset..offset + 6]);
            }
        }
    }
    result
}

struct Index {
    stop: HashSet<String>,
    postings: HashMap<String, Vec<(usize, usize)>>,
    lens: Vec<f64>,
    avg: f64,
}

impl Index {
    fn new(texts: Vec<String>, stop: HashSet<String>) -> Self {
        let mut postings: HashMap<String, Vec<(usize, usize)>> = HashMap::new();
        let mut lens = Vec::with_capacity(texts.len());
        for (i, text) in texts.into_iter().enumerate() {
            let tokens = terms(&text, &stop);
            lens.push(tokens.len().max(1) as f64);
            let mut tf = HashMap::new();
            for token in tokens {
                *tf.entry(token).or_insert(0usize) += 1;
            }
            for (token, n) in tf {
                if let Some(list) = postings.get_mut(token) {
                    list.push((i, n));
                } else {
                    postings.insert(token.to_owned(), vec![(i, n)]);
                }
            }
        }
        let avg = lens.iter().sum::<f64>() / lens.len().max(1) as f64;
        Self {
            stop,
            postings,
            lens,
            avg,
        }
    }

    fn score(&self, query: &str) -> Vec<f64> {
        let mut scores = vec![0.0; self.lens.len()];
        let mut counts = HashMap::new();
        let mut order = Vec::new();
        for term in terms(query, &self.stop) {
            let count = counts.entry(term).or_insert(0usize);
            if *count == 0 {
                order.push(term);
            }
            *count += 1;
        }
        for term in order {
            let Some(list) = self.postings.get(term) else {
                continue;
            };
            let idf = ((scores.len() as f64 + 1.0) / (list.len() as f64 + 0.5)).ln() + 1.0;
            let weight = 1.0 + (counts[term] as f64).ln_1p();
            for &(i, count) in list {
                let f = count as f64;
                let denom = f + 1.5 * (0.25 + 0.75 * (self.lens[i] / self.avg));
                scores[i] += idf * weight * ((f * 2.5) / denom);
            }
        }
        scores
    }
}

fn respond(index: &mut Option<Index>, request: Request) -> Option<Reply> {
    if request.v != 1 {
        return None;
    }
    match (request.texts, request.stopwords) {
        (Some(texts), Some(stop)) => *index = Some(Index::new(texts, stop)),
        (None, None) => {}
        _ => return None,
    }
    Some(Reply {
        v: 1,
        id: request.id,
        scores: index.as_ref()?.score(&request.query),
    })
}

fn main() -> io::Result<()> {
    let mut index = None;
    let mut out = io::BufWriter::new(io::stdout().lock());
    for line in io::stdin().lock().lines() {
        // End the session on protocol failure. Do not print any input or snippets.
        let Ok(request) = serde_json::from_str(&line?) else {
            break;
        };
        let Some(reply) = respond(&mut index, request) else {
            break;
        };
        serde_json::to_writer(&mut out, &reply)?;
        out.write_all(b"\n")?;
        out.flush()?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lexical_order_and_boundaries() {
        let stop = HashSet::from(["the".to_owned()]);
        assert_eq!(
            terms("指尖力 the 水 ai μxfoo 024 áb 夹爪 🧪", &stop),
            ["xfoo", "024", "指尖", "尖力", "水", "夹爪"]
        );
    }

    #[test]
    fn weighting_and_empty_docs() {
        let idx = Index::new(vec!["abc abc".into(), "".into()], HashSet::new());
        let expected = (2.0f64.ln() + 1.0) * (1.0 + 3.0f64.ln()) * 5.0 / 3.875;
        let got = idx.score("abc abc");
        assert!((got[0] - expected).abs() < 1e-12);
        assert_eq!(got[1], 0.0);
    }

    #[test]
    fn require_initial_index_and_replace_atomically() {
        let req = |texts: Option<Vec<String>>| Request {
            v: 1,
            id: 1,
            stopwords: texts.as_ref().map(|_| HashSet::new()),
            texts,
            query: "servo".into(),
        };
        let mut idx = None;
        assert!(respond(&mut idx, req(None)).is_none());
        let first = respond(&mut idx, req(Some(vec!["servo".into()]))).unwrap();
        assert!(first.scores[0] > 0.0);
        assert_eq!(respond(&mut idx, req(None)).unwrap().scores, first.scores);
        let second = respond(&mut idx, req(Some(vec!["other".into()]))).unwrap();
        assert_eq!(second.scores, vec![0.0]);
    }
}
