//! Local layout checks. Inputs are measurements in thousandths of a point,
//! policy thresholds in thousandths of their unit and opaque equality IDs.
//! Locations, strings, source pixels and file paths stay with the caller.
use serde::{Deserialize, Serialize};
use std::{collections::HashMap, io};

const SCALE: i64 = 1000;
const TEXT: u8 = 0;
const FIGURE: u8 = 1;
const IMAGE: u8 = 2;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    v: u8,
    policy: Policy,
    rows: Vec<Row>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct Policy {
    min_figure_font_pt: i32,
    min_caption_ratio: i32,
    min_image_dpi: i32,
    overflow_tolerance_pt: i32,
    check_duplicates: bool,
}

#[derive(Deserialize, Default)]
#[serde(deny_unknown_fields)]
struct Row {
    kind: u8,
    width: i32,
    height: i32,
    rect: [i32; 4],
    font: Option<i32>,
    caption: Option<i32>,
    uncertain: Option<bool>,
    pixels: Option<[u32; 2]>,
    group: Option<u32>,
}

impl Row {
    fn valid(&self) -> bool {
        let [x0, y0, x1, y1] = self.rect;
        if self.width <= 0 || self.height <= 0 || x1 <= x0 || y1 <= y0 {
            return false;
        }
        let no_font = self.font.is_none() && self.caption.is_none() && self.uncertain.is_none();
        let no_image = self.pixels.is_none() && self.group.is_none();
        match self.kind {
            TEXT => no_font && no_image,
            FIGURE => {
                no_image
                    && self.uncertain.is_some()
                    && self.font.is_none_or(|f| f > 0)
                    && self.caption.is_none_or(|c| c > 0)
            }
            IMAGE => {
                no_font && self.pixels.is_none_or(|[w, h]| w > 0 && h > 0) && self.group != Some(0)
            }
            _ => false,
        }
    }
}

#[derive(Serialize, PartialEq, Debug)]
#[serde(rename_all = "kebab-case")]
enum Rule {
    PageOverflow,
    FigureFont,
    FigureCaptionRatio,
    ImageDpi,
    ImageDuplicate,
}

#[derive(Serialize, Debug)]
struct Finding {
    index: usize,
    rule: Rule,
    observed: Option<i64>,
    uncertain: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    first: Option<usize>,
}

// Both inputs are positive. Round at the same precision used for thresholds.
fn ratio(num: i64, den: i64) -> i64 {
    (num + den / 2) / den
}

fn lint(req: &Input) -> Result<Vec<Finding>, &'static str> {
    let p = &req.policy;
    if req.v != 1
        || p.min_figure_font_pt <= 0
        || p.min_caption_ratio < 0
        || p.min_image_dpi <= 0
        || p.overflow_tolerance_pt < 0
    {
        return Err("invalid paper linter request");
    }
    let mut out = Vec::new();
    let mut groups = HashMap::new();
    for (index, r) in req.rows.iter().enumerate() {
        if !r.valid() {
            return Err("invalid paper linter measurement");
        }
        let [x0, y0, x1, y1] = r.rect.map(i64::from);
        let overflow = (-x0)
            .max(-y0)
            .max(x1 - i64::from(r.width))
            .max(y1 - i64::from(r.height));
        if overflow > i64::from(p.overflow_tolerance_pt) {
            out.push(Finding {
                index,
                rule: Rule::PageOverflow,
                observed: Some(overflow),
                uncertain: false,
                first: None,
            });
        }
        let mut minimum = |rule, observed: Option<i64>, threshold: i32| {
            let uncertain = observed.is_none() || r.uncertain == Some(true);
            if uncertain || observed.is_some_and(|n| n < i64::from(threshold)) {
                out.push(Finding {
                    index,
                    rule,
                    observed,
                    uncertain,
                    first: None,
                });
            }
        };
        if r.kind == FIGURE {
            let font = r.font.map(i64::from);
            minimum(Rule::FigureFont, font, p.min_figure_font_pt);
            if p.min_caption_ratio > 0 {
                let relative = font
                    .zip(r.caption)
                    .map(|(f, c)| ratio(f * SCALE, i64::from(c)));
                minimum(Rule::FigureCaptionRatio, relative, p.min_caption_ratio);
            }
        } else if r.kind == IMAGE {
            let dpi = r.pixels.map(|[width, height]| {
                // A stretched placement can be inadequate on just one axis.
                let axis = |px: u32, length| ratio(i64::from(px) * 72 * SCALE * SCALE, length);
                axis(width, x1 - x0).min(axis(height, y1 - y0))
            });
            minimum(Rule::ImageDpi, dpi, p.min_image_dpi);
            if p.check_duplicates {
                let (observed, first) = match r.group {
                    None => (None, None),
                    Some(group) => {
                        let (first, count) = groups.entry(group).or_insert((index, 0));
                        *count += 1;
                        if *count == 1 {
                            continue;
                        }
                        (Some(*count), Some(*first))
                    }
                };
                out.push(Finding {
                    index,
                    rule: Rule::ImageDuplicate,
                    observed,
                    uncertain: observed.is_none(),
                    first,
                });
            }
        }
    }
    Ok(out)
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let req: Input = serde_json::from_reader(io::stdin().lock())?;
    let findings = lint(&req)?;
    serde_json::to_writer(
        io::stdout().lock(),
        &serde_json::json!({"v":1,"findings":findings}),
    )?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(rows: Vec<Row>) -> Input {
        Input {
            v: 1,
            rows,
            policy: Policy {
                min_figure_font_pt: 8000,
                min_caption_ratio: 800,
                min_image_dpi: 300000,
                overflow_tolerance_pt: 500,
                check_duplicates: true,
            },
        }
    }

    fn image() -> Row {
        Row {
            kind: IMAGE,
            width: 72000,
            height: 72000,
            rect: [0, 0, 72000, 72000],
            pixels: Some([300, 300]),
            group: Some(1),
            ..Row::default()
        }
    }

    #[test]
    fn checks_weaker_axis_and_keeps_first_location() {
        let rows = vec![
            image(),
            Row {
                pixels: Some([300, 190]),
                ..image()
            },
            image(),
        ];
        let out = lint(&request(rows)).unwrap();
        assert_eq!(out.len(), 3);
        assert_eq!(out[0].rule, Rule::ImageDpi);
        assert_eq!(out[0].observed, Some(190000));
        assert_eq!(out[1].first, Some(0));
        assert_eq!(out[2].observed, Some(3));
    }

    #[test]
    fn low_confidence_and_missing_measurements_stay_uncertain() {
        let figure = Row {
            kind: FIGURE,
            font: Some(6500),
            uncertain: Some(true),
            pixels: None,
            group: None,
            ..image()
        };
        let out = lint(&request(vec![figure])).unwrap();
        assert_eq!(out.len(), 2);
        assert!(out.iter().all(|r| r.uncertain));
        assert_eq!(out[1].observed, None);
    }

    #[test]
    fn reject_invalid_input_instead_of_silently_omitting_rows() {
        for row in [
            Row {
                rect: [1, 1, 1, 2],
                ..image()
            },
            Row {
                kind: TEXT,
                ..image()
            },
            Row {
                pixels: Some([0, 1]),
                ..image()
            },
            Row { kind: 8, ..image() },
        ] {
            assert!(lint(&request(vec![row])).is_err());
        }
        let mut bad = request(vec![image()]);
        bad.policy.min_image_dpi = 0;
        assert!(lint(&bad).is_err());
        bad.v = 2;
        assert!(lint(&bad).is_err());
    }
}
