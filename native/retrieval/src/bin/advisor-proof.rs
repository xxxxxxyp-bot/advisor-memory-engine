//! Conservative join of independent evidence. References are indices into the
//! current reading cut. No model text, credentials or mentor notes are needed.
use serde::Deserialize;
use std::collections::HashSet;
use std::io::{self, Read};

#[derive(Deserialize)]
struct Batch {
    v: u8,
    jobs: Vec<Job>,
}

#[derive(Deserialize)]
struct Job {
    mode: String,
    requirements: Vec<bool>,
    answers: Vec<Answer>,
}

#[derive(Deserialize)]
struct Answer {
    part: usize,
    state: String,
    scope: String,
    refs: Vec<usize>,
}

fn adjudicate(job: &Job) -> &'static str {
    let expected = match job.mode.as_str() {
        "pass" => "covered",
        "exception" => "excluded",
        _ => return "unknown",
    };
    if job.requirements.is_empty() || job.requirements.len() != job.answers.len() {
        return "unknown";
    }
    let mut seen = HashSet::new();
    let mut partial = false;
    for a in &job.answers {
        if !seen.insert(a.part) || a.part >= job.requirements.len() {
            return "unknown";
        }
        let unique: HashSet<_> = a.refs.iter().copied().collect();
        if unique.len() != a.refs.len() {
            return "unknown";
        }
        match a.state.as_str() {
            "conflict" => return "conflict",
            "partial" | "missing" => partial = true,
            state if state == expected => {
                if a.scope != "same" || unique.is_empty() {
                    return "unknown";
                }
                // Separate occurrences are needed for cross-location claims.
                // Adjacent lines of the same passage count as just one.
                if job.requirements[a.part]
                    && unique.iter().max().unwrap() - unique.iter().min().unwrap() < unique.len()
                {
                    partial = true;
                }
            }
            _ => return "unknown",
        }
    }
    if partial {
        "partial"
    } else {
        "complete"
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut body = String::new();
    io::stdin().read_to_string(&mut body)?;
    let batch: Batch = serde_json::from_str(&body)?;
    if batch.v != 1 {
        return Err("unsupported version".into());
    }
    let result: Vec<_> = batch.jobs.iter().map(adjudicate).collect();
    println!("{}", serde_json::json!({"v":1,"results":result}));
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sample() -> Job {
        Job {
            mode: "pass".into(),
            requirements: vec![false, true],
            answers: vec![
                Answer {
                    part: 0,
                    state: "covered".into(),
                    scope: "same".into(),
                    refs: vec![0],
                },
                Answer {
                    part: 1,
                    state: "covered".into(),
                    scope: "same".into(),
                    refs: vec![3, 14],
                },
            ],
        }
    }
    #[test]
    fn no_partial_release() {
        let mut j = sample();
        assert_eq!(adjudicate(&j), "complete");
        j.answers[1].refs = vec![3, 4];
        assert_eq!(adjudicate(&j), "partial");
        j.answers[1].refs = vec![3, 4, 5];
        assert_eq!(adjudicate(&j), "partial");
        j.answers[1].state = "conflict".into();
        assert_eq!(adjudicate(&j), "conflict");
        j.answers.pop();
        assert_eq!(adjudicate(&j), "unknown");
    }
    #[test]
    fn no_cross_scope_or_repeated_ids() {
        let mut j = sample();
        j.answers[0].scope = "other".into();
        assert_eq!(adjudicate(&j), "unknown");
        let mut j = sample();
        j.answers[1].part = 0;
        assert_eq!(adjudicate(&j), "unknown");
        let mut j = sample();
        j.answers[1].refs = vec![3, 3];
        assert_eq!(adjudicate(&j), "unknown");
    }
    #[test]
    fn exceptions_require_their_own_evidence() {
        let mut j = sample();
        j.mode = "exception".into();
        assert_eq!(adjudicate(&j), "unknown");
        for a in &mut j.answers {
            a.state = "excluded".into();
        }
        assert_eq!(adjudicate(&j), "complete");
        j.answers[0].refs.clear();
        assert_eq!(adjudicate(&j), "unknown");
    }
}
