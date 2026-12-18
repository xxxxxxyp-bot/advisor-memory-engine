//! Expand verified offsets within one continuous, visible prose run. The JS
//! caller separates pages, gaps and headings. Only UTF-16 offsets leave here.
use serde::{Deserialize, Serialize};
use std::{io, process::ExitCode};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    v: u8,
    runs: Vec<String>,
    rows: Vec<Row>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Row {
    run: usize,
    start: usize,
    end: usize,
}

#[derive(Debug, PartialEq, Serialize)]
struct Range {
    start: usize,
    end: usize,
}

#[derive(Serialize)]
struct Response {
    v: u8,
    ranges: Vec<Option<Range>>,
}

struct Run {
    chars: Vec<char>,
    offsets: Vec<usize>,
    sentences: Vec<Range>,
}

fn dot(s: &[char], i: usize) -> bool {
    let mut left = i;
    while left > 0 && (s[left - 1].is_ascii_alphabetic() || s[left - 1] == '.') {
        left -= 1;
    }
    let token = s[left..i].iter().collect::<String>().to_ascii_lowercase();
    let before = s[..left].iter().rev().find(|c| !c.is_whitespace());
    let after = s[i + 1..].iter().find(|c| !c.is_whitespace());
    if i > 0 && s[i - 1].is_ascii_digit() && after.is_some_and(char::is_ascii_digit) {
        return false;
    }
    if before.is_some_and(char::is_ascii_digit) && (token.len() == 1 || token == "ms") {
        return true; // e.g. 12 N.
    }
    let abbreviations = "fig figs eq eqs tab tabs sec secs ch chap no nos vol pp p ref refs alg app dr mr mrs ms prof vs etc al e.g i.e cf approx incl resp";
    token.len() != 1
        && !token.contains('.')
        && !abbreviations.split_ascii_whitespace().any(|a| a == token)
}

fn skip_space(s: &[char], mut i: usize) -> usize {
    while i < s.len() && s[i].is_whitespace() {
        i += 1;
    }
    i
}

fn sentences(s: &[char]) -> Vec<Range> {
    let mut result = Vec::new();
    let mut start = skip_space(s, 0);
    for i in 0..s.len() {
        if i < start || !".?!。！？".contains(s[i]) {
            continue;
        }
        let mut end = i + 1;
        while end < s.len() && "\"'”’»」』）】)]}".contains(s[end]) {
            end += 1;
        }
        if s[i] == '.' && ((end < s.len() && !s[end].is_whitespace()) || !dot(s, i)) {
            continue;
        }
        if s[i] != '.' && end < s.len() && "?!！？".contains(s[end]) {
            continue;
        }
        if i > start
            && !s[start].is_ascii_lowercase()
            && !",;:，、；：.?!。！？-".contains(s[start])
        {
            result.push(Range { start, end });
        }
        start = skip_space(s, end);
    }
    result
}

fn linked(chars: &[char]) -> bool {
    let t = chars
        .iter()
        .collect::<String>()
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ")
        .to_lowercase();
    for prefix in [
        "",
        "in ",
        "for ",
        "under ",
        "with ",
        "from ",
        "using ",
        "based on ",
    ] {
        if let Some(rest) = t.strip_prefix(prefix) {
            if ["this ", "these ", "such "]
                .iter()
                .any(|cue| rest.starts_with(cue))
            {
                return true;
            }
        }
    }
    [
        "specifically,",
        "that is,",
        "for example,",
        "这意味着",
        "这表明",
        "在这",
        "其中",
        "具体而言",
        "例如",
        "由此",
        "上述",
    ]
    .iter()
    .any(|cue| t.starts_with(cue))
}

impl Run {
    fn new(text: &str) -> Self {
        let chars: Vec<char> = text.chars().collect();
        let sentences = sentences(&chars);
        let mut offsets = vec![0];
        for c in &chars {
            offsets.push(offsets.last().unwrap() + c.len_utf16());
        }
        Self {
            chars,
            offsets,
            sentences,
        }
    }

    fn expand(&self, row: &Row) -> Option<Range> {
        let start = self.offsets.binary_search(&row.start).ok()?;
        let end = self.offsets.binary_search(&row.end).ok()?;
        if start >= end {
            return None;
        }
        let list = &self.sentences;
        let mut left = list
            .iter()
            .position(|r| r.start <= start && start < r.end)?;
        let mut right = list.iter().position(|r| r.start < end && end <= r.end)?;
        let adjacent = |i: usize| {
            self.chars[list[i].end..list[i + 1].start]
                .iter()
                .all(|c| c.is_whitespace())
        };
        let refers_back = |i: usize| linked(&self.chars[list[i].start..list[i].end]);
        if !(left..right).all(adjacent) {
            return None;
        }
        // Only directly adjoining explanations, never a chain of inferences.
        if left > 0 && adjacent(left - 1) && refers_back(left) {
            left -= 1;
        }
        if right + 1 < list.len() && adjacent(right) && refers_back(right + 1) {
            right += 1;
        }
        let start = self.offsets[list[left].start];
        let end = self.offsets[list[right].end];
        (start != row.start || end != row.end).then_some(Range { start, end })
    }
}

fn main() -> ExitCode {
    let Ok(Request { v: 1, runs, rows }) = serde_json::from_reader(io::stdin().lock()) else {
        return ExitCode::FAILURE;
    };
    let runs: Vec<_> = runs.iter().map(|text| Run::new(text)).collect();
    let ranges = rows
        .iter()
        .map(|row| runs.get(row.run)?.expand(row))
        .collect();
    if serde_json::to_writer(io::stdout().lock(), &Response { v: 1, ranges }).is_ok() {
        ExitCode::SUCCESS
    } else {
        ExitCode::FAILURE
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn context(text: &str, quote: &str) -> Option<String> {
        let start = text[..text.find(quote)?].encode_utf16().count();
        let range = Run::new(text).expand(&Row {
            run: 0,
            start,
            end: start + quote.encode_utf16().count(),
        })?;
        Some(
            String::from_utf16(&text.encode_utf16().collect::<Vec<_>>()[range.start..range.end])
                .unwrap(),
        )
    }

    #[test]
    fn preserves_ranges_and_numeric_terms() {
        let s = "🦾 Prior. As in Fig. 2.1, x is −0.\n25 N. Next result.";
        assert_eq!(
            context(s, "x is").unwrap(),
            "As in Fig. 2.1, x is −0.\n25 N."
        );
        assert_eq!(
            context("前言。估计值为 2.5。其他。", "为").unwrap(),
            "估计值为 2.5。"
        );
    }

    #[test]
    fn only_complete_direct_neighbors() {
        let s = "Prior. We used a sensor. In this setup, it drifted. Next result.";
        let expected = "We used a sensor. In this setup, it drifted.";
        assert_eq!(context(s, "We used a sensor.").unwrap(), expected);
        assert_eq!(context(s, "In this setup, it drifted.").unwrap(), expected);
        assert_eq!(context(s, "Next result."), None);
        assert_eq!(context("Prior. We used a sensor", "used"), None);
        assert_eq!(
            context("partial at page start. Next sentence.", "partial"),
            None
        );
    }
}
