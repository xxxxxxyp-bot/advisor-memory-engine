//! Split coordinated requests using only grammatical and object cues.
//! Source text, comment IDs, document addresses and grants stay in the host.
use serde::{Deserialize, Serialize};
use std::io;

const UNKNOWN: usize = 0;
const COUNT: usize = 1;

#[derive(Deserialize, Default)]
struct Cue {
    role: usize,
    object: usize,
    // A new verb can introduce an independent but unclassified request.
    request: bool,
    // Bare countable noun coordinated with an earlier explicit count.
    nominal: bool,
    // Qualifiers, examples and alternatives remain with their antecedent.
    dependent: bool,
}

#[derive(Deserialize)]
struct Input {
    v: u32,
    groups: Vec<Vec<Cue>>,
}

#[derive(Debug, PartialEq, Serialize)]
struct Part {
    at: usize,
    role: usize,
    object: usize,
}

fn plan(cues: &[Cue]) -> Vec<Part> {
    let mut parts: Vec<Part> = Vec::new();
    for (index, cue) in cues.iter().enumerate() {
        if cue.dependent && index > 0 {
            continue;
        }
        let previous = parts.last();
        let mut role = cue.role;
        if role == UNKNOWN
            && cue.nominal
            && !cue.request
            && cue.object != UNKNOWN
            && previous.is_some_and(|p| p.role == COUNT && p.object != cue.object)
        {
            role = COUNT;
        }
        if role == UNKNOWN && !cue.request {
            continue;
        }
        let object = if role == UNKNOWN { UNKNOWN } else { cue.object };
        if !cue.request {
            // A shared preamble ("Specify the train, validation and test
            // split") is part of the first object, not a separate obligation.
            if let Some(last) = parts.last_mut() {
                if last.role == UNKNOWN {
                    last.role = role;
                    last.object = object;
                    continue;
                }
                if last.role == role && last.object == object {
                    continue;
                }
            }
        }
        parts.push(Part {
            at: if parts.is_empty() { 0 } else { index },
            role,
            object,
        });
    }
    // Never erase a comment because its language or object is unfamiliar.
    if parts.is_empty() {
        parts.push(Part {
            at: 0,
            role: UNKNOWN,
            object: UNKNOWN,
        });
    }
    parts
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let input: Input = serde_json::from_reader(io::stdin().lock())?;
    if input.v != 1 {
        return Err("unsupported parts protocol".into());
    }
    let plans: Vec<_> = input.groups.iter().map(|group| plan(group)).collect();
    serde_json::to_writer(
        io::stdout().lock(),
        &serde_json::json!({"v":1,"plans":plans}),
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn share_a_count_but_not_across_a_new_request_or_example() {
        let first = Cue {
            role: COUNT,
            object: 1,
            request: true,
            ..Default::default()
        };
        let noun = || Cue {
            object: 2,
            nominal: true,
            ..Default::default()
        };
        let parts = plan(&[
            first,
            Cue {
                dependent: true,
                ..noun()
            },
            noun(),
            Cue {
                role: 3,
                request: true,
                ..Default::default()
            },
            noun(),
        ]);
        assert_eq!(parts.iter().map(|p| p.at).collect::<Vec<_>>(), [0, 2, 3]);
        assert_eq!(parts[1].role, COUNT);
    }

    #[test]
    fn preserve_preambles_and_unknowns() {
        let parts = plan(&[
            Cue {
                request: true,
                ..Default::default()
            },
            Cue::default(),
            Cue {
                role: 3,
                ..Default::default()
            },
        ]);
        assert_eq!(
            parts,
            [Part {
                at: 0,
                role: 3,
                object: 0
            }]
        );
        assert_eq!(plan(&[Cue::default()])[0].role, UNKNOWN);
    }
}
