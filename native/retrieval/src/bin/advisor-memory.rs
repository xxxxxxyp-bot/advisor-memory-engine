//! One-shot projection over ordered, scoped event metadata. No persistent state.
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io;
use std::process::ExitCode;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    v: u8,
    events: Vec<Event>,
    query: Query,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Query {
    mentor_id: String,
    project_id: String,
    paper_id: String,
    lineage_id: String,
    stage: String,
    ancestors: HashSet<String>,
    for_model: bool,
}

#[derive(Default, Deserialize, PartialEq)]
#[serde(default, rename_all = "camelCase", deny_unknown_fields)]
struct Event {
    id: String,
    r#type: String,
    mentor_id: String,
    project_id: String,
    paper_id: String,
    lineage_id: String,
    issue_id: String,
    target_id: String,
    source_id: String,
    task: String,
    stage: String,
    allow_model: bool,
    outcome: String,
}

#[derive(Serialize)]
struct Projection<'a> {
    v: u8,
    followups: Vec<&'a str>,
    preferences: Vec<&'a str>,
}

fn project(request: &Request) -> Option<Projection<'_>> {
    let q = &request.query;
    if request.v != 1
        || [&q.mentor_id, &q.project_id, &q.paper_id, &q.lineage_id]
            .iter()
            .any(|s| s.trim().is_empty())
    {
        return None;
    }
    let mut seen = HashMap::new();
    let mut sources = HashMap::new();
    let mut open = HashSet::new();
    let mut decisions = HashMap::new();
    let mut followups = Vec::new();
    let mut preferences = Vec::new();
    for e in &request.events {
        if e.mentor_id != q.mentor_id || e.project_id != q.project_id || e.id.is_empty() {
            continue;
        }
        let id = e.id.as_str();
        if let Some(previous) = seen.insert(id, e) {
            if previous != e {
                return None;
            }
            continue;
        }
        match e.r#type.as_str() {
            "correction" => {
                if e.paper_id.is_empty()
                    || e.lineage_id.is_empty()
                    || e.issue_id.is_empty()
                    || !matches!(
                        e.outcome.as_str(),
                        "open" | "resolved" | "dismissed" | "unknown"
                    )
                {
                    continue;
                }
                sources.insert(id, e);
                if e.outcome == "open"
                    && e.lineage_id == q.lineage_id
                    && e.paper_id != q.paper_id
                    && q.ancestors.contains(&e.paper_id)
                    && (!q.for_model || e.allow_model)
                {
                    followups.push(id);
                    open.insert(id);
                }
            }
            "resolve" => {
                if e.lineage_id == q.lineage_id
                    && (e.paper_id == q.paper_id || q.ancestors.contains(&e.paper_id))
                {
                    open.remove(e.target_id.as_str());
                }
            }
            "proposal" => {
                let Some(source) = sources.get(e.source_id.as_str()) else {
                    continue;
                };
                if source.lineage_id != q.lineage_id
                    && source.paper_id != q.paper_id
                    && !q.ancestors.contains(&source.paper_id)
                    && matches!(e.task.as_str(), "writing" | "science")
                    && !q.stage.is_empty()
                    && (e.stage == "*" || e.stage == q.stage)
                {
                    preferences.push(id);
                    decisions.insert(id, None);
                }
            }
            "approve" | "reject" | "revoke" => {
                if let Some(choice) = decisions.get_mut(e.target_id.as_str()) {
                    // Exactly one decision, with withdrawal taking precedence forever.
                    if e.r#type == "revoke" || choice.is_none() {
                        *choice = Some(e.r#type == "approve" && (!q.for_model || e.allow_model));
                    }
                }
            }
            _ => {}
        }
    }
    // Never derive presentation order from hash iteration or approval time.
    followups.retain(|id| open.contains(id));
    preferences.retain(|id| decisions[id] == Some(true));
    Some(Projection {
        v: 1,
        followups,
        preferences,
    })
}

fn main() -> ExitCode {
    let Ok(request) = serde_json::from_reader(io::stdin().lock()) else {
        return ExitCode::FAILURE;
    };
    let Some(result) = project(&request) else {
        return ExitCode::FAILURE;
    };
    match serde_json::to_writer(io::stdout().lock(), &result) {
        Ok(()) => ExitCode::SUCCESS,
        Err(_) => ExitCode::FAILURE,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fixture() -> Request {
        serde_json::from_value(serde_json::json!({
            "v": 1,
            "query": {
                "mentorId":"m","projectId":"p","paperId":"a2","lineageId":"a",
                "ancestors":["a1"],"stage":"draft","forModel":true
            },
            "events":[
                {"id":"c","type":"correction","mentorId":"m","projectId":"p",
                 "paperId":"a1","lineageId":"a","issueId":"i","outcome":"open","allowModel":true},
                {"id":"t","type":"proposal","mentorId":"m","projectId":"p",
                 "sourceId":"c","task":"writing","stage":"draft"},
                {"id":"ok","type":"approve","mentorId":"m","projectId":"p","targetId":"t","allowModel":true}
            ]
        })).unwrap()
    }

    #[test]
    fn followups_are_independent_of_project_permission() {
        let mut r = fixture();
        assert_eq!(project(&r).unwrap().followups, ["c"]);
        assert!(project(&r).unwrap().preferences.is_empty());
        r.query.lineage_id = "b".into();
        r.query.ancestors.clear();
        assert_eq!(project(&r).unwrap().preferences, ["t"]);
        r.events[2].allow_model = false;
        assert!(project(&r).unwrap().preferences.is_empty());
        r.query.for_model = false;
        assert_eq!(project(&r).unwrap().preferences, ["t"]);
        r.events[0].project_id = "other".into();
        assert!(project(&r).unwrap().preferences.is_empty());
    }

    #[test]
    fn reject_unknown_protocol_or_conflicting_event_id() {
        let mut r = fixture();
        r.v = 2;
        assert!(project(&r).is_none());
        r.v = 1;
        r.events[2].id = "c".into();
        assert!(project(&r).is_none());
    }
}
