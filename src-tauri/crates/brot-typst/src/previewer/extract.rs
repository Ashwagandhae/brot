use std::ops::Range;

use typst::WorldExt;
use typst::ecow::EcoVec;
use typst::diag::SourceResult;
use typst_html::{HtmlDocument, HtmlElement, HtmlNode, tag};

use crate::previewer::html_node::node_to_string;
use crate::previewer::world::SimpleWorld;

pub fn extract_selection(
    world: &SimpleWorld,
    document: &HtmlDocument,
    selection: Range<usize>,
) -> SourceResult<String> {
    let body = document.root().children.iter().find_map(|node| match node {
        HtmlNode::Element(el) if el.tag == tag::body => Some(el),
        _ => None,
    });
    let Some(body) = body else {
        return Ok(String::new());
    };

    let mut kept = filter_children(world, &body.children, &selection).kept;

    while kept.first().is_some_and(is_whitespace_text) {
        kept.remove(0);
    }
    while kept.last().is_some_and(is_whitespace_text) {
        kept.pop();
    }

    let mut out = String::new();
    for node in &kept {
        out.push_str(&node_to_string(document, node)?);
    }
    Ok(out)
}

fn is_whitespace_text(node: &HtmlNode) -> bool {
    matches!(node, HtmlNode::Text(text, _) if text.chars().all(char::is_whitespace))
}

enum Extracted {
    Keep(HtmlNode),
    Drop,
    Generated,
}

struct Filtered {
    kept: Vec<HtmlNode>,
    any_keep: bool,
    any_spanned: bool,
}

fn filter_children(world: &SimpleWorld, children: &[HtmlNode], sel: &Range<usize>) -> Filtered {
    let extracted: Vec<(Extracted, &HtmlNode)> = children
        .iter()
        .map(|child| (extract_node(world, child, sel), child))
        .collect();
    let any_keep = extracted
        .iter()
        .any(|(e, _)| matches!(e, Extracted::Keep(_)));
    let any_spanned = extracted
        .iter()
        .any(|(e, _)| !matches!(e, Extracted::Generated));
    let mut kept = Vec::new();
    for (e, original) in extracted {
        match e {
            Extracted::Keep(node) => kept.push(node),
            Extracted::Generated if any_keep => kept.push(original.clone()),
            _ => {}
        }
    }
    Filtered {
        kept,
        any_keep,
        any_spanned,
    }
}

fn extract_node(world: &SimpleWorld, node: &HtmlNode, sel: &Range<usize>) -> Extracted {
    match node {
        HtmlNode::Tag(_) => Extracted::Generated,
        HtmlNode::Text(text, span) => {
            let Some(range) = world.range(*span) else {
                return Extracted::Generated;
            };
            match overlap(&range, sel) {
                Overlap::None => Extracted::Drop,
                Overlap::Contained => Extracted::Keep(node.clone()),
                Overlap::Partial(within) => slice_text(world, node, text, &range, &within),
            }
        }
        HtmlNode::Frame(_) => match world.range(node.span()) {
            None => Extracted::Generated,
            Some(range) => match overlap(&range, sel) {
                Overlap::None => Extracted::Drop,
                _ => Extracted::Keep(node.clone()),
            },
        },
        HtmlNode::Element(el) => extract_element(world, el, sel),
    }
}

fn extract_element(world: &SimpleWorld, el: &HtmlElement, sel: &Range<usize>) -> Extracted {
    let range = effective_range(world, el);
    if let Some(range) = &range {
        match overlap(range, sel) {
            Overlap::None => return Extracted::Drop,
            Overlap::Contained => return Extracted::Keep(HtmlNode::Element(el.clone())),
            Overlap::Partial(_) => {}
        }
    }

    if el.children.is_empty() {
        return match range {
            Some(_) => Extracted::Keep(HtmlNode::Element(el.clone())),
            None => Extracted::Generated,
        };
    }

    let filtered = filter_children(world, &el.children, sel);
    if filtered.any_keep {
        let mut shell = el.clone();
        shell.children = filtered.kept.into_iter().collect::<EcoVec<_>>();
        Extracted::Keep(HtmlNode::Element(shell))
    } else if filtered.any_spanned {
        Extracted::Drop
    } else if range.is_some() {
        Extracted::Keep(HtmlNode::Element(el.clone()))
    } else {
        Extracted::Generated
    }
}


fn effective_range(world: &SimpleWorld, el: &HtmlElement) -> Option<Range<usize>> {
    let mut acc = world.range(el.span);
    for child in &el.children {
        let child_range = match child {
            HtmlNode::Element(child_el) => effective_range(world, child_el),
            _ => world.range(child.span()),
        };
        if let Some(r) = child_range {
            acc = Some(match acc {
                Some(a) => a.start.min(r.start)..a.end.max(r.end),
                None => r,
            });
        }
    }
    acc
}

enum Overlap {
    None,
    Contained,
    Partial(Range<usize>),
}

fn overlap(range: &Range<usize>, sel: &Range<usize>) -> Overlap {
    if range.start >= sel.end || range.end <= sel.start {
        return Overlap::None;
    }
    if sel.start <= range.start && range.end <= sel.end {
        return Overlap::Contained;
    }
    Overlap::Partial(range.start.max(sel.start)..range.end.min(sel.end))
}

fn slice_text(
    world: &SimpleWorld,
    node: &HtmlNode,
    text: &str,
    range: &Range<usize>,
    within: &Range<usize>,
) -> Extracted {
    
    if world.main_source().text().get(range.clone()) == Some(text) {
        let start = within.start - range.start;
        let end = within.end - range.start;
        if let Some(sliced) = text.get(start..end) {
            if sliced.is_empty() {
                return Extracted::Drop;
            }
            return Extracted::Keep(HtmlNode::text(sliced, node.span()));
        }
    }
    Extracted::Keep(node.clone())
}


