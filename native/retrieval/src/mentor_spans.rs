//! A run consists of consecutive visible blocks of one page. Positions use
//! UTF-16 units so the caller can slice the original JS strings verbatim.
use serde::Serialize;

#[derive(Serialize)]
pub struct SpanRange {
    pub last: usize,
    start: usize,
    end: usize,
}

struct Glyph {
    ch: char,
    block: usize,
    offset: usize,
    wrap: bool,
}

pub struct Run(Vec<Glyph>);

impl Run {
    pub fn new(blocks: &[String]) -> Self {
        let mut source = Vec::new();
        for (block, text) in blocks.iter().enumerate() {
            if text.trim().is_empty() {
                break;
            }
            let mut offset = 0;
            let mut space = block > 0;
            let mut wrap = space;
            for ch in text.chars() {
                if ch.is_whitespace() {
                    space = true;
                    wrap |= ch == '\n';
                } else {
                    if space && !source.is_empty() {
                        source.push(Glyph {
                            ch: ' ',
                            block,
                            offset,
                            wrap,
                        });
                    }
                    source.push(Glyph {
                        ch,
                        block,
                        offset,
                        wrap: false,
                    });
                    space = false;
                    wrap = false;
                }
                offset += ch.len_utf16();
            }
        }
        Self(source)
    }

    fn hyphen_break(&self, pos: usize) -> bool {
        let s = &self.0;
        s[pos].ch == '-'
            && pos > 0
            && pos + 2 < s.len()
            && s[pos + 1].wrap
            && s[pos - 1].ch.is_alphabetic()
            && s[pos + 2].ch.is_alphabetic()
    }

    // In production an exact substring still does not prove a quantity if
    // it cuts into a number or a unit, or strips its sign.
    fn intact(&self, first: usize, last: usize) -> bool {
        let s = &self.0;
        let at = |i: usize| s.get(i).map_or(' ', |g| g.ch);
        let before = at(first.wrapping_sub(1));
        let prior = at(first.wrapping_sub(2));
        let after = at(last + 1);
        let sign = |c| matches!(c, '-' | '−' | '+' | '±');
        let decimal = |c| matches!(c, '.' | ',');
        let digit = |c: char| c.is_ascii_digit();
        let word = |c: char| c.is_ascii_alphanumeric();
        !(digit(at(first))
            && (digit(before) || sign(before) || (before == ' ' && sign(prior)) || decimal(before))
            || decimal(at(first)) && (digit(before) || sign(before)) && digit(at(first + 1))
            || decimal(at(last)) && last > 0 && digit(at(last - 1)) && digit(after)
            || digit(at(last))
                && (digit(after)
                    || (decimal(after) && digit(at(last + 2)))
                    || matches!(after, '%' | '‰' | '°'))
            || word(before) && word(at(first))
            || word(at(last)) && word(after)
            || at(last).is_ascii_alphabetic() && matches!(after, '/' | '²' | '³' | '⁻'))
    }

    pub fn find(&self, anchor: usize, quote: &str, strict: bool) -> Option<SpanRange> {
        let q: Vec<char> = quote
            .split_whitespace()
            .collect::<Vec<_>>()
            .join(" ")
            .chars()
            .collect();
        let first = *q.first()?;
        let s = &self.0;
        let start = s.partition_point(|g| g.block < anchor);
        for i in start..s.len() {
            if s[i].block != anchor || s.len() - i < q.len() {
                break;
            }
            if s[i].ch != first {
                continue;
            }
            let (mut j, mut k) = (i, 0);
            while j < s.len() {
                // Only a letter-hyphen at a real wrap permits joining words.
                // "two-\nstep" admits "two- step", "two-step" and "twostep".
                if self.hyphen_break(j) && q[k] != '-' {
                    j += 2;
                }
                if s[j].ch != q[k] {
                    break;
                }
                k += 1;
                if k == q.len() {
                    if strict && !self.intact(i, j) {
                        break;
                    }
                    return Some(SpanRange {
                        last: s[j].block,
                        start: s[i].offset,
                        end: s[j].offset + s[j].ch.len_utf16(),
                    });
                }
                j += if (!strict || j > i) && self.hyphen_break(j) && q[k] != ' ' {
                    2
                } else {
                    1
                };
            }
        }
        None
    }
}
