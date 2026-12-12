//! In-memory file content search over the notes corpus: a corpus of
//! file contents, a query cache, and query narrowing so each extra
//! typed character only filters the previous hits.

use std::fs;
use std::path::PathBuf;
use std::sync::Arc;

use grep_matcher::Matcher;
use grep_regex::{RegexMatcher, RegexMatcherBuilder};
use grep_searcher::{Searcher, SearcherBuilder, Sink, SinkMatch};

const CACHE_SIZE: usize = 64;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum CaseMatching {
    #[default]
    Smart,
    Respect,
    Ignore,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum QueryKind {
    #[default]
    Literal,
    Regex,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Query {
    pub text: String,
    pub kind: QueryKind,
    pub case: CaseMatching,
}

impl Query {
    pub fn literal(text: impl Into<String>) -> Self {
        Self {
            text: text.into(),
            ..Self::default()
        }
    }

    pub fn regex(text: impl Into<String>) -> Self {
        Self {
            kind: QueryKind::Regex,
            ..Self::literal(text)
        }
    }

    pub fn is_case_sensitive(&self) -> bool {
        match self.case {
            CaseMatching::Respect => true,
            CaseMatching::Ignore => false,
            CaseMatching::Smart => self.text.chars().any(char::is_uppercase),
        }
    }

    fn matcher(&self) -> Result<RegexMatcher, grep_regex::Error> {
        RegexMatcherBuilder::new()
            .line_terminator(Some(b'\n'))
            .case_insensitive(!self.is_case_sensitive())
            .fixed_strings(self.kind == QueryKind::Literal)
            .build(&self.text)
    }

    /// whether this query can only match a subset of `old`'s hits
    pub fn narrows(&self, old: &Query) -> bool {
        old.kind == QueryKind::Literal
            && self.kind == QueryKind::Literal
            && !old.text.is_empty()
            && !self.text.contains('\n')
            && (self.is_case_sensitive() || !old.is_case_sensitive())
            && old
                .matcher()
                .is_ok_and(|m| m.is_match(self.text.as_bytes()).unwrap_or(false))
    }
}

#[derive(Clone, Debug)]
pub struct Hit {
    pub file: u32,
    pub line_number: u64,
    /// the matched line without its trailing newline
    pub line: Arc<str>,
    /// absolute byte offset of the line start within the file
    line_offset: u64,
    /// byte range of the first match within `line`
    match_start: usize,
    match_end: usize,
}


struct Corpus {
    /// paths as given (typically notes-relative)
    names: Vec<String>,
    contents: Vec<Vec<u8>>,
}

impl Corpus {
    fn load(files: &[(String, PathBuf)]) -> Self {
        let (names, contents): (Vec<_>, Vec<_>) = files
            .iter()
            .filter_map(|(name, path)| {
                let bytes = fs::read(path).ok()?;
                (!bytes.contains(&0)).then(|| (name.clone(), bytes))
            })
            .unzip();
        Self { names, contents }
    }
}

pub struct ContentSearcher {
    corpus: Corpus,
    cache: Vec<(Query, Arc<[Hit]>)>,
}

impl ContentSearcher {
    /// reads every (name, path) file into memory
    pub fn new(files: &[(String, PathBuf)]) -> Self {
        Self {
            corpus: Corpus::load(files),
            cache: Vec::new(),
        }
    }

    pub fn name(&self, hit: &Hit) -> &str {
        &self.corpus.names[hit.file as usize]
    }

    /// the match and a few words around it: the snippet text plus the
    /// char range of the match within it (for highlighting). The after
    /// context continues onto following lines, rendering each line break
    /// as ⏎ so short lines still show what comes next.
    pub fn context(&self, hit: &Hit, around: usize) -> (String, std::ops::Range<usize>) {
        let line = &*hit.line;
        let mut start = hit.match_start.saturating_sub(around);
        while !line.is_char_boundary(start) {
            start -= 1;
        }
        // cut at a word boundary where possible
        if start > 0 {
            if let Some(space) = line[start..hit.match_start].find(' ') {
                start += space + 1;
            }
        }

        let content = &self.corpus.contents[hit.file as usize];
        let after_start = hit.line_offset as usize + hit.match_end;
        let after_end = (after_start + around * 4).min(content.len());
        let after = String::from_utf8_lossy(&content[after_start..after_end]);

        let mut tail = String::new();
        let mut budget = around;
        let mut chars = after.chars().peekable();
        while budget > 0 {
            let Some(c) = chars.next() else { break };
            if c == '\n' || c == '\r' {
                // one ⏎ per blank-ish gap, leading indentation swallowed
                while matches!(chars.peek(), Some(' ' | '\t' | '\n' | '\r')) {
                    chars.next();
                }
                if chars.peek().is_none() {
                    break;
                }
                tail.push('⏎');
            } else {
                tail.push(c);
            }
            budget -= 1;
        }
        // don't end mid-word when the budget ran out
        if budget == 0 {
            if let Some(space) = tail.rfind(' ') {
                tail.truncate(space);
            }
        }

        let snippet = format!("{}{tail}", &line[start..hit.match_end]);
        let match_chars_start = line[start..hit.match_start].chars().count();
        let match_chars = line[hit.match_start..hit.match_end].chars().count();
        (snippet, match_chars_start..match_chars_start + match_chars)
    }

    /// absolute utf16 range of the match, for editor selections
    pub fn utf16_range(&self, hit: &Hit) -> (usize, usize) {
        let content = &self.corpus.contents[hit.file as usize];
        let line_start = hit.line_offset as usize;
        let prefix = String::from_utf8_lossy(&content[..line_start + hit.match_start]);
        let start: usize = prefix.chars().map(char::len_utf16).sum();
        let matched: usize = hit.line[hit.match_start..hit.match_end]
            .chars()
            .map(char::len_utf16)
            .sum();
        (start, start + matched)
    }

    pub fn search(&mut self, query: &Query) -> Result<Arc<[Hit]>, String> {
        if query.text.is_empty() {
            return Ok(Arc::from([]));
        }
        if let Some((_, hits)) = self.cache.iter().find(|(q, _)| q == query) {
            return Ok(hits.clone());
        }
        let matcher = query.matcher().map_err(|e| e.to_string())?;

        let parent = self
            .cache
            .iter()
            .filter_map(|(q, hits)| query.narrows(q).then_some(hits))
            .min_by_key(|hits| hits.len())
            .cloned();
        let mut hits = Vec::new();
        if let Some(parent) = parent {
            for hit in parent.iter() {
                let Ok(Some(found)) = matcher.find(hit.line.as_bytes()) else {
                    continue;
                };
                hits.push(Hit {
                    match_start: found.start(),
                    match_end: found.end(),
                    ..hit.clone()
                });
            }
        } else {
            let mut searcher = SearcherBuilder::new().line_number(true).build();
            for (file, bytes) in (0..).zip(&self.corpus.contents) {
                searcher
                    .search_slice(
                        &matcher,
                        bytes,
                        CollectSink {
                            file,
                            matcher: &matcher,
                            hits: &mut hits,
                        },
                    )
                    .map_err(|e| e.to_string())?;
            }
        }

        let hits: Arc<[Hit]> = hits.into();
        self.cache.push((query.clone(), hits.clone()));
        if self.cache.len() > CACHE_SIZE {
            self.cache.remove(0);
        }
        Ok(hits)
    }
}

struct CollectSink<'a> {
    file: u32,
    matcher: &'a RegexMatcher,
    hits: &'a mut Vec<Hit>,
}

impl Sink for CollectSink<'_> {
    type Error = std::io::Error;

    fn matched(&mut self, _searcher: &Searcher, m: &SinkMatch<'_>) -> Result<bool, Self::Error> {
        let raw = m.bytes();
        let line = String::from_utf8_lossy(raw);
        let line = line.trim_end_matches(['\r', '\n']);
        let found = self
            .matcher
            .find(line.as_bytes())
            .ok()
            .flatten()
            .unwrap_or_else(|| grep_matcher::Match::zero(0));
        self.hits.push(Hit {
            file: self.file,
            line_number: m.line_number().unwrap_or(0),
            line: line.into(),
            line_offset: m.absolute_byte_offset(),
            match_start: found.start(),
            match_end: found.end(),
        });
        Ok(true)
    }
}
