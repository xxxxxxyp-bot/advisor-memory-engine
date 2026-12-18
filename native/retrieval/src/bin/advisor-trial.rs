//! Plan and score use metadata only. The spans diagnostic and production
//! verifier process text in memory and return only positions in the input.
#[path = "../mentor_spans.rs"]
mod mentor_spans;
use mentor_spans::{Run, SpanRange};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::io;
use std::process::ExitCode;

type Check<T> = Result<T, &'static str>;

#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase", deny_unknown_fields)]
enum Request {
    Plan {
        v: u8,
        events: Vec<Event>,
        targets: Vec<Target>,
    },
    Score {
        v: u8,
        events: Vec<Event>,
        rows: Vec<Row>,
        trials: Vec<Trial>,
    },
    Spans {
        v: u8,
        cases: Vec<SpanCase>,
    },
    Verify {
        v: u8,
        runs: Vec<Vec<String>>,
        rows: Vec<Quote>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Event {
    id: String,
    ms: u64,
    scope: String,
    usable: bool,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Target {
    id: String,
    ms: u64,
    scope: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Row {
    id: String,
    group: String,
    ms: u64,
    scope: String,
    history: Vec<String>,
    eligible: bool,
    base: bool,
    memory: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Trial {
    id: String,
    group: String,
    base_ids: Vec<String>,
    memory_ids: Vec<String>,
    science_ids: Vec<String>,
    added: Vec<Added>,
    input: u64,
    output: u64,
    ms: u64,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Added {
    id: String,
    label: Label,
}

#[derive(Deserialize)]
#[serde(rename_all = "snake_case")]
enum Label {
    Supported,
    FalsePositive,
    Duplicate,
    Uncertain,
}

#[derive(Serialize)]
#[serde(untagged)]
enum Response<'a> {
    Plan {
        v: u8,
        windows: Vec<Window<'a>>,
    },
    Score {
        v: u8,
        groups: BTreeMap<&'a str, Counts>,
    },
    Spans {
        v: u8,
        spans: Vec<Span<'a>>,
    },
    Verify {
        v: u8,
        matches: Vec<Option<SpanRange>>,
    },
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SpanCase {
    id: String,
    blocks: Vec<String>,
    anchor: usize,
    quote: String,
}

#[derive(Serialize)]
struct Span<'a> {
    id: &'a str,
    end: Option<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Quote {
    run: usize,
    anchor: usize,
    quote: String,
}

fn span_end(case: &SpanCase) -> Option<usize> {
    // The original diagnostic allows arbitrary literal substrings.
    let run = Run::new(case.blocks.get(case.anchor..)?);
    Some(case.anchor + run.find(0, &case.quote, false)?.last)
}

#[derive(Serialize)]
struct Window<'a> {
    id: &'a str,
    history: Vec<&'a str>,
}

#[derive(Default, Serialize)]
#[serde(rename_all = "camelCase")]
struct Counts {
    labels: usize,
    base_hits: usize,
    memory_hits: usize,
    opportunities: usize,
    base_misses: usize,
    memory_misses: usize,
    rescued: usize,
    regressions: usize,
    trials: usize,
    base_reviews: usize,
    memory_reviews: usize,
    science: usize,
    retained: usize,
    added: usize,
    supported: usize,
    false_positive: usize,
    duplicate: usize,
    uncertain: usize,
    input: u64,
    output: u64,
    ms: u64,
}

fn field(s: &str) -> Check<&str> {
    if s.trim().is_empty() {
        Err("blank_identifier")
    } else {
        Ok(s)
    }
}

fn index(events: &[Event]) -> Check<HashMap<&str, &Event>> {
    let mut by_id = HashMap::new();
    for e in events {
        field(&e.scope)?;
        if by_id.insert(field(&e.id)?, e).is_some() {
            return Err("duplicate_event");
        }
    }
    Ok(by_id)
}

fn plan<'a>(events: &'a [Event], targets: &'a [Target]) -> Check<Response<'a>> {
    let mut scopes: HashMap<&str, Vec<&Event>> = HashMap::new();
    for e in index(events)?.into_values().filter(|e| e.usable) {
        scopes.entry(&e.scope).or_default().push(e);
    }
    for timeline in scopes.values_mut() {
        timeline.sort_unstable_by_key(|e| (e.ms, &e.id));
    }
    let mut seen = HashSet::new();
    let mut windows = Vec::with_capacity(targets.len());
    for target in targets {
        if !seen.insert(field(&target.id)?) {
            return Err("duplicate_target");
        }
        let timeline = scopes
            .get(field(&target.scope)?)
            .map_or(&[][..], Vec::as_slice);
        // Equal timestamps cannot establish which decision was known first.
        let cutoff = timeline.partition_point(|e| e.ms < target.ms);
        let history = timeline[..cutoff].iter().map(|e| e.id.as_str()).collect();
        windows.push(Window {
            id: &target.id,
            history,
        });
    }
    Ok(Response::Plan { v: 1, windows })
}

fn distinct(ids: &[String]) -> Check<HashSet<&str>> {
    let mut seen = HashSet::new();
    for id in ids {
        if !seen.insert(field(id)?) {
            return Err("duplicate_review_id");
        }
    }
    Ok(seen)
}

impl Counts {
    fn record_label(&mut self, row: &Row, index: &HashMap<&str, &Event>) -> Check<()> {
        field(&row.scope)?;
        if row.eligible && row.history.is_empty() {
            return Err("missing_repeat_history");
        }
        let mut prev = None;
        for id in &row.history {
            let e = index.get(id.as_str()).ok_or("unknown_event")?;
            if e.scope != row.scope || !e.usable || e.ms >= row.ms {
                return Err("forbidden_history");
            }
            let key = (e.ms, &e.id);
            if prev.is_some_and(|p| p >= key) {
                return Err("unordered_or_duplicate_history");
            }
            prev = Some(key);
        }
        self.labels += 1;
        self.base_hits += row.base as usize;
        self.memory_hits += row.memory as usize;
        // A missed topic counts as repeat work only if an earlier relevant
        // correction actually existed, as determined by independent coding.
        if row.eligible {
            self.opportunities += 1;
            self.base_misses += (!row.base) as usize;
            self.memory_misses += (!row.memory) as usize;
            self.rescued += (!row.base && row.memory) as usize;
            self.regressions += (row.base && !row.memory) as usize;
        }
        Ok(())
    }

    fn record_trial(&mut self, trial: &Trial) -> Check<()> {
        let base = distinct(&trial.base_ids)?;
        let memory = distinct(&trial.memory_ids)?;
        let science = distinct(&trial.science_ids)?;
        if !science.is_subset(&base) {
            return Err("unknown_science_review");
        }
        let mut added: HashSet<_> = memory.difference(&base).copied().collect();
        for review in &trial.added {
            if !added.remove(review.id.as_str()) {
                return Err("unexpected_or_duplicate_addition");
            }
            match review.label {
                Label::Supported => self.supported += 1,
                Label::FalsePositive => self.false_positive += 1,
                Label::Duplicate => self.duplicate += 1,
                Label::Uncertain => self.uncertain += 1,
            }
        }
        if !added.is_empty() {
            return Err("unlabeled_addition");
        }
        self.trials += 1;
        self.base_reviews += base.len();
        self.memory_reviews += memory.len();
        self.science += science.len();
        self.retained += science.intersection(&memory).count();
        self.added += trial.added.len();
        self.input = self
            .input
            .checked_add(trial.input)
            .ok_or("input_overflow")?;
        self.output = self
            .output
            .checked_add(trial.output)
            .ok_or("output_overflow")?;
        self.ms = self.ms.checked_add(trial.ms).ok_or("time_overflow")?;
        Ok(())
    }
}

fn evaluate(request: &Request) -> Check<Response<'_>> {
    match request {
        Request::Verify { v: 1, runs, rows } => {
            let texts: Vec<_> = runs.iter().map(|r| Run::new(r)).collect();
            let matches = rows
                .iter()
                .map(|row| texts.get(row.run)?.find(row.anchor, &row.quote, true))
                .collect();
            Ok(Response::Verify { v: 1, matches })
        }
        Request::Spans { v: 1, cases } => {
            let mut seen = HashSet::new();
            let mut spans = Vec::with_capacity(cases.len());
            for case in cases {
                if !seen.insert(field(&case.id)?) {
                    return Err("duplicate_span_case");
                }
                spans.push(Span {
                    id: &case.id,
                    end: span_end(case),
                });
            }
            Ok(Response::Spans { v: 1, spans })
        }
        Request::Plan {
            v: 1,
            events,
            targets,
        } => plan(events, targets),
        Request::Score {
            v: 1,
            events,
            rows,
            trials,
        } => {
            let by_id = index(events)?;
            let mut groups: BTreeMap<&str, Counts> = BTreeMap::new();
            let mut labels = HashSet::new();
            let mut pairs = HashSet::new();
            for row in rows {
                if !labels.insert((field(&row.group)?, field(&row.id)?)) {
                    return Err("duplicate_label");
                }
                groups
                    .entry(&row.group)
                    .or_default()
                    .record_label(row, &by_id)?;
            }
            for trial in trials {
                if !pairs.insert((field(&trial.group)?, field(&trial.id)?)) {
                    return Err("duplicate_trial");
                }
                groups
                    .entry(&trial.group)
                    .or_default()
                    .record_trial(trial)?;
            }
            Ok(Response::Score { v: 1, groups })
        }
        _ => Err("unsupported_version"),
    }
}

fn main() -> ExitCode {
    let Ok(request) = serde_json::from_reader(io::stdin().lock()) else {
        eprintln!("invalid_trial_request");
        return ExitCode::FAILURE;
    };
    match evaluate(&request) {
        Ok(result) if serde_json::to_writer(io::stdout().lock(), &result).is_ok() => {
            ExitCode::SUCCESS
        }
        Ok(_) => ExitCode::FAILURE,
        Err(code) => {
            eprintln!("{code}");
            ExitCode::FAILURE
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    fn run(input: Value) -> Check<Value> {
        let request = serde_json::from_value(input).map_err(|_| "invalid")?;
        Ok(serde_json::to_value(evaluate(&request)?).unwrap())
    }

    #[test]
    fn spans_match_anchor_substrings_and_wrapped_words() {
        let input = json!({"v":1,"op":"spans","cases":[
            {"id":"same","anchor":1,"blocks":["other","prefix λ  5 N end"],"quote":"λ 5 N"},
            {"id":"many","anchor":0,"blocks":["prefix the mea-","sured force","was 5 N here"],"quote":"the measured force was 5 N"},
            {"id":"dash","anchor":0,"blocks":["the closed-","loop test"],"quote":"closed-loop"},
            {"id":"line","anchor":0,"blocks":["the two-\nstep imple-\nmentation"],"quote":"two-step implementation"},
            {"id":"exact","anchor":0,"blocks":["the closed-","loop test"],"quote":"closed- loop"}
        ]});
        assert_eq!(
            run(input).unwrap(),
            json!({"v":1,"spans":[
                {"id":"same","end":1},{"id":"many","end":2},{"id":"dash","end":1},
                {"id":"line","end":0},{"id":"exact","end":1}
            ]})
        );
    }

    #[test]
    fn spans_never_skip_blocks_change_units_or_reanchor_quotes() {
        for (blocks, anchor, quote) in [
            (vec!["start", "middle", "end"], 0, "start end"),
            (vec!["start", "", "end"], 0, "start end"),
            (vec!["start", "actual label"], 0, "actual label"),
            (vec!["begin", "end"], 1, "begin end"),
            (vec!["range 5-", "10 N"], 0, "range 510 N"),
            (vec!["range 5", "10 N"], 0, "range 510 N"),
            (vec!["range 10", "mN"], 0, "range 10 N"),
            (vec!["range 10", "mN"], 0, "range 10mN"),
            (vec!["in-line"], 0, "inline"),
            (vec!["start", "end"], 2, "end"),
            (vec!["start", "end"], 0, "  "),
        ] {
            let input = json!({"v":1,"op":"spans","cases":[{"id":"case","blocks":blocks,"anchor":anchor,"quote":quote}]});
            assert_eq!(
                run(input).unwrap(),
                json!({"v":1,"spans":[{"id":"case","end":null}]})
            );
        }
    }

    #[test]
    fn verify_returns_original_utf16_ranges_and_protects_quantities() {
        let input = json!({"v":1,"op":"verify","runs":[
            ["🏫 test mea-", "sured −12.5 mN!", "next"],
            ["−", "12.5 N"]
        ],"rows":[
            {"run":0,"anchor":0,"quote":"measured −12.5 mN"},
            {"run":0,"anchor":1,"quote":"−12.5 mN"},
            {"run":0,"anchor":1,"quote":"12.5 mN"},
            {"run":0,"anchor":1,"quote":"5 mN"},
            {"run":0,"anchor":1,"quote":"−12.5 m"},
            {"run":0,"anchor":0,"quote":"next"},
            {"run":1,"anchor":1,"quote":"12.5 N"},
            {"run":1,"anchor":0,"quote":"− 12.5 N"}
        ]});
        assert_eq!(
            run(input).unwrap(),
            json!({"v":1,"matches":[
                {"start":8,"last":1,"end":14},
                {"start":6,"last":1,"end":14},
                null, null, null, null, null,
                {"start":0,"last":1,"end":6}
            ]})
        );
    }

    fn events() -> Value {
        json!([
            {"id":"b","scope":"p","ms":2,"usable":true},
            {"id":"after","scope":"p","ms":4,"usable":true},
            {"id":"other","scope":"q","ms":0,"usable":true},
            {"id":"denied","scope":"p","ms":0,"usable":false},
            {"id":"a","scope":"p","ms":2,"usable":true},
            {"id":"first","scope":"p","ms":1,"usable":true}
        ])
    }

    fn score() -> Value {
        json!({"v":1,"op":"score","events":events(),"rows":[
            {"id":"x","group":"g","scope":"p","ms":3,"history":["first","b"],"eligible":true,"base":false,"memory":true},
            {"id":"y","group":"g","scope":"p","ms":1,"history":[],"eligible":false,"base":false,"memory":true},
            {"id":"z","group":"g","scope":"p","ms":5,"history":["after"],"eligible":true,"base":true,"memory":false}
        ],"trials":[
            {"id":"t","group":"g","baseIds":["i","j"],"scienceIds":["i","j"],
             "memoryIds":["i","w","x","y","z"],"input":123,"output":42,"ms":800,"added":[
                {"id":"w","label":"supported"},{"id":"x","label":"false_positive"},
                {"id":"y","label":"duplicate"},{"id":"z","label":"uncertain"}]}
        ]})
    }

    #[test]
    fn plan_is_strict_deterministic_and_preserves_target_order() {
        let input = json!({"v":1,"op":"plan","events":events(),"targets":[
            {"id":"later","scope":"p","ms":4},{"id":"earlier","scope":"p","ms":2},
            {"id":"empty","scope":"unknown","ms":99}
        ]});
        assert_eq!(
            run(input).unwrap(),
            json!({"v":1,"windows":[
                {"id":"later","history":["first","a","b"]},{"id":"earlier","history":["first"]},
                {"id":"empty","history":[]}
            ]})
        );
    }

    #[test]
    fn repeat_opportunities_are_a_subset_and_science_can_be_lost() {
        let result = run(score()).unwrap();
        assert_eq!(
            result["groups"]["g"],
            json!({
                "labels":3,"baseHits":1,"memoryHits":2,"opportunities":2,
                "baseMisses":1,"memoryMisses":1,"rescued":1,"regressions":1,
                "trials":1,"baseReviews":2,"memoryReviews":5,"science":2,"retained":1,
                "added":4,"supported":1,"falsePositive":1,"duplicate":1,"uncertain":1,
                "input":123,"output":42,"ms":800
            })
        );
    }

    #[test]
    fn rejects_leaked_or_out_of_order_history() {
        for history in [
            json!([]),
            json!(["after"]),
            json!(["other"]),
            json!(["denied"]),
            json!(["unknown"]),
            json!(["first", "first"]),
            json!(["b", "a"]),
        ] {
            let mut input = score();
            input["rows"][0]["history"] = history;
            assert!(run(input).is_err());
        }
        let mut input = score();
        input["rows"][0]["ms"] = json!(2);
        assert!(run(input).is_err());
    }

    #[test]
    fn rejects_repeated_ids_and_unaccounted_additions() {
        for key in ["events", "rows", "trials"] {
            let mut input = score();
            let duplicate = input[key][0].clone();
            input[key].as_array_mut().unwrap().push(duplicate);
            assert!(run(input).is_err());
        }
        for (field, value) in [
            ("baseIds", json!(["i", "i", "j"])),
            ("scienceIds", json!(["w"])),
            ("added", json!([])),
            ("memoryIds", json!(["i", "x", "y", "z"])),
        ] {
            let mut input = score();
            input["trials"][0][field] = value;
            assert!(run(input).is_err());
        }
    }
}
