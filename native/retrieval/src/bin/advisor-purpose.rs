//! Attribute requested edits, never paper quality. Inputs are indices into
//! the host's bilingual cue inventory. Neither text nor identifiers are sent.
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;
use std::io;

type Cues = BTreeSet<usize>;

#[derive(Deserialize)]
struct Rule {
    // Each alternative must bind its own action and object in ONE request.
    require: Cues,
    context: Cues,
    exclude: Cues,
}

#[derive(Deserialize)]
struct Comment {
    clauses: Vec<Cues>,
    quoted: Cues,
}

#[derive(Deserialize)]
struct Input {
    v: u32,
    rules: Vec<Rule>,
    comments: Vec<Comment>,
}

#[derive(Debug, PartialEq, Serialize)]
struct Decision {
    // The order is the host's rule order, independent of clause order.
    candidates: Vec<usize>,
    contextual: Vec<usize>,
}

fn infer(comment: &Comment, rules: &[Rule]) -> Decision {
    let mut candidates = Vec::new();
    let mut contextual = Vec::new();
    for (index, rule) in rules.iter().enumerate() {
        let mut supported = false;
        let mut direct = false;
        for clause in &comment.clauses {
            if !rule.require.is_subset(clause) || !rule.exclude.is_disjoint(clause) {
                continue;
            }
            if rule.context.is_subset(clause) {
                direct = true;
                break;
            }
            // Context can establish the domain of a reference, never its
            // requested action or the object of that action.
            supported |= rule
                .context
                .difference(clause)
                .all(|c| comment.quoted.contains(c));
        }
        if direct || supported {
            candidates.push(index);
            if !direct {
                contextual.push(index);
            }
        }
    }
    Decision {
        candidates,
        contextual,
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let input: Input = serde_json::from_reader(io::stdin().lock())?;
    if input.v != 1 {
        return Err("unsupported purpose protocol".into());
    }
    let decisions: Vec<_> = input
        .comments
        .iter()
        .map(|c| infer(c, &input.rules))
        .collect();
    serde_json::to_writer(
        io::stdout().lock(),
        &serde_json::json!({"v":1,"decisions":decisions}),
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn no_action_object_or_negation_leakage() {
        let rules = [Rule {
            require: Cues::from([0, 1]),
            context: Cues::from([2]),
            exclude: Cues::from([3]),
        }];
        let mut comment = Comment {
            clauses: vec![Cues::from([0]), Cues::from([1]), Cues::from([0, 1, 3])],
            quoted: Cues::from([0, 1, 2]),
        };
        assert!(infer(&comment, &rules).candidates.is_empty());
        comment.clauses.push(Cues::from([0, 1]));
        assert_eq!(infer(&comment, &rules).contextual, [0]);
        comment.clauses.push(Cues::from([0, 1, 2]));
        assert_eq!(infer(&comment, &rules).candidates, [0]);
        assert!(infer(&comment, &rules).contextual.is_empty());
    }
}
