//! Independent coordinate and exact decimal joins for percentage claims.
//! Neither comment text nor manuscript blocks enter this worker.
use serde::{Deserialize, Serialize};
use std::io;

#[derive(Deserialize)]
struct Input {
    v: u32,
    jobs: Vec<Job>,
}

#[derive(Deserialize)]
struct Job {
    columns: Vec<Column>,
    rows: Vec<Row>,
    observations: Vec<Observation>,
    claims: Vec<Claim>,
}

#[derive(Deserialize)]
struct Column {
    left: f64,
    right: f64,
}

#[derive(Deserialize)]
struct Row {
    metric: String,
    threshold: String,
    unit: String,
    top: f64,
    height: f64,
    values: Vec<Option<String>>,
}

#[derive(Deserialize)]
struct Observation {
    left: f64,
    right: f64,
    top: f64,
    height: f64,
    values: Vec<String>,
}

#[derive(Deserialize)]
struct Claim {
    metric: String,
    threshold: String,
    unit: String,
    column: usize,
    value: String,
}

#[derive(Serialize)]
struct Hit {
    row: usize,
    observation: usize,
    matches: bool,
}

fn only<T>(mut iter: impl Iterator<Item = T>) -> Option<T> {
    let first = iter.next()?;
    iter.next().is_none().then_some(first)
}

impl Observation {
    fn aligned(&self, row: &Row) -> bool {
        (self.top - row.top).abs() <= self.height.min(row.height) * 0.5
    }

    fn overlaps(&self, column: &Column) -> bool {
        self.left < column.right && self.right > column.left
    }
}

impl Job {
    fn resolve(&self, claim: &Claim) -> Option<Hit> {
        let column = self.columns.get(claim.column)?;
        let (row, target) = only(self.rows.iter().enumerate().filter(|(_, r)| {
            r.metric == claim.metric && r.threshold == claim.threshold && r.unit == claim.unit
        }))?;
        let value = target.values.get(claim.column)?.as_ref()?;
        let (observation, block) = only(
            self.observations
                .iter()
                .enumerate()
                .filter(|(_, o)| o.aligned(target) && o.overlaps(column)),
        )?;
        // PDF extraction can merge side-by-side cells into a single block.
        // Its scalar count must match the number of column footprints exactly.
        let overlaps = self
            .columns
            .iter()
            .enumerate()
            .filter_map(|(i, c)| block.overlaps(c).then_some(i))
            .collect::<Vec<_>>();
        if overlaps.len() != block.values.len()
            || self.rows.iter().filter(|r| block.aligned(r)).count() != 1
            || (overlaps.len() > 1 && block.height > target.height * 1.5)
        {
            return None;
        }
        for (col, scalar) in overlaps.into_iter().zip(&block.values) {
            if target.values.get(col)?.as_ref()? != scalar {
                return None;
            }
        }
        Some(Hit {
            row,
            observation,
            matches: value == &claim.value,
        })
    }
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let input: Input = serde_json::from_reader(io::stdin().lock())?;
    if input.v != 1 {
        return Err("unknown protocol".into());
    }
    let hits: Vec<Vec<_>> = input
        .jobs
        .iter()
        .map(|j| j.claims.iter().map(|c| j.resolve(c)).collect())
        .collect();
    serde_json::to_writer(
        io::stdout().lock(),
        &serde_json::json!({ "v": 1, "hits": hits }),
    )?;
    Ok(())
}
