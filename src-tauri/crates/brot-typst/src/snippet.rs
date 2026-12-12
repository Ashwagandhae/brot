//! evaluates `-snippet` notes: notes whose first matching metadata is a
//! dict with a `snippet` key holding a value or an (arg-names, function)
//! generator pair

use anyhow::{Context, Result, anyhow, bail};
use serde::{Deserialize, Serialize};
use ts_rs::TS;
use typst::foundations::{Element, Label, Selector, Value};
use typst::introspection::{Introspector, MetadataElem};
use typst::utils::PicoStr;
use typst_html::{HtmlDocument, HtmlElement, HtmlNode, attr, tag};

use crate::previewer::html_node::node_to_string;
use crate::previewer::world::SimpleWorld;

/// what a snippet note declares, readable without running the generator
#[derive(Debug, Clone)]
pub struct SnippetMeta {
    pub keyword: Option<String>,
    pub arg_names: Vec<String>,
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[ts(export)]
#[serde(tag = "type", content = "value", rename_all = "camelCase")]
pub enum SnippetOutputKind {
    Text(String),
    Html(String),
}

#[derive(Serialize, Deserialize, TS, Clone, Debug, PartialEq)]
#[ts(export)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum SnippetTitle {
    None,
    #[serde(rename_all = "camelCase")]
    Text { value: String },
    /// a lazy title generator; evaluate again with title args to resolve
    #[serde(rename_all = "camelCase")]
    Generator { arg_names: Vec<String> },
}

#[derive(Serialize, Deserialize, TS, Clone, Debug)]
#[ts(export)]
#[serde(rename_all = "camelCase")]
pub struct SnippetEval {
    pub title: SnippetTitle,
    /// start and optional end, relative to the start of the inserted text
    pub selection: Option<(u32, Option<u32>)>,
    pub output: SnippetOutputKind,
}

pub fn extract_snippet_meta(content: &str) -> Option<SnippetMeta> {
    let mut world = SimpleWorld::new();
    world.main_source_mut().replace(content);
    let document: HtmlDocument = typst::compile(&world).output.ok()?;
    let selector = Selector::Elem(Element::of::<MetadataElem>(), None);
    for elem in document.introspector().query(&selector) {
        let Some(metadata) = elem.to_packed::<MetadataElem>() else {
            continue;
        };
        let Value::Dict(dict) = &metadata.value else {
            continue;
        };
        let Ok(snippet) = dict.get("snippet") else {
            continue;
        };
        let keyword = dict.get("keyword").ok().and_then(|value| match value {
            Value::Str(s) => Some(s.as_str().to_owned()),
            _ => None,
        });
        return Some(SnippetMeta {
            keyword,
            arg_names: generator_arg_names(snippet),
        });
    }
    None
}

/// the declared arg names when the snippet is an (names, function) pair
fn generator_arg_names(value: &Value) -> Vec<String> {
    let Value::Array(array) = value else {
        return Vec::new();
    };
    let items: Vec<&Value> = array.iter().collect();
    let [Value::Array(names), Value::Func(_)] = items.as_slice() else {
        return Vec::new();
    };
    names
        .iter()
        .filter_map(|name| match name {
            Value::Str(s) => Some(s.as_str().to_owned()),
            _ => None,
        })
        .collect()
}

/// `args` are JSON-encoded typst values passed positionally to the
/// generator; `title_args` likewise for the title generator, which stays
/// unevaluated when they are absent
pub fn evaluate_snippet(
    content: &str,
    args: &[String],
    title_args: Option<&[String]>,
) -> Result<SnippetEval> {
    let args_json = format!("[{}]", args.join(","));
    // validate so a malformed arg fails here, not inside typst
    serde_json::from_str::<serde_json::Value>(&args_json).context("snippet args are not JSON")?;
    let title_args_json = title_args.map(|args| format!("[{}]", args.join(",")));
    if let Some(json) = &title_args_json {
        serde_json::from_str::<serde_json::Value>(json).context("title args are not JSON")?;
    }

    let main = build_eval_source(content, &args_json, title_args_json.as_deref());
    let mut world = SimpleWorld::new();
    world.main_source_mut().replace(&main);
    let document: HtmlDocument = typst::compile(&world).output.map_err(|diags| {
        anyhow!(
            "snippet failed: {}",
            diags
                .iter()
                .map(|diag| diag.message.as_str())
                .collect::<Vec<_>>()
                .join("; ")
        )
    })?;

    let label = Label::new(PicoStr::intern("brot-snippet-result")).unwrap();
    let matches = document.introspector().query(&Selector::Label(label));
    let result = matches
        .first()
        .and_then(|elem| elem.to_packed::<MetadataElem>())
        .context("snippet produced no result")?;
    let Value::Dict(dict) = &result.value else {
        bail!("snippet result is not a dict");
    };

    let title = match dict.get("title").ok() {
        Some(Value::Str(s)) => SnippetTitle::Text {
            value: s.as_str().to_owned(),
        },
        Some(Value::Dict(generator)) => SnippetTitle::Generator {
            arg_names: match generator.get("args").ok() {
                Some(Value::Array(names)) => names
                    .iter()
                    .filter_map(|name| match name {
                        Value::Str(s) => Some(s.as_str().to_owned()),
                        _ => None,
                    })
                    .collect(),
                _ => Vec::new(),
            },
        },
        _ => SnippetTitle::None,
    };
    let selection = dict.get("selection").ok().and_then(parse_selection);
    let output = match dict.get("text").ok() {
        Some(Value::Str(s)) => SnippetOutputKind::Text(s.as_str().to_owned()),
        _ => SnippetOutputKind::Html(extract_output_html(&document)?),
    };

    Ok(SnippetEval {
        title,
        selection,
        output,
    })
}

fn parse_selection(value: &Value) -> Option<(u32, Option<u32>)> {
    let int = |value: &Value| match value {
        Value::Int(i) => Some((*i).max(0) as u32),
        _ => None,
    };
    match value {
        Value::Int(_) => Some((int(value)?, None)),
        Value::Array(array) => {
            let items: Vec<&Value> = array.iter().collect();
            let [from, to] = items.as_slice() else {
                return None;
            };
            Some((int(from)?, Some(int(to)?)))
        }
        _ => None,
    }
}

const OUTPUT_ID: &str = "brot-snippet-output";

fn extract_output_html(document: &HtmlDocument) -> Result<String> {
    let body = document
        .root()
        .children
        .iter()
        .find_map(|node| match node {
            HtmlNode::Element(el) if el.tag == tag::body => Some(el),
            _ => None,
        })
        .context("no html body")?;
    let output = find_element_by_id(body, OUTPUT_ID).context("no snippet output element")?;
    let mut html = String::new();
    for child in &output.children {
        html.push_str(
            &node_to_string(document, child).map_err(|_| anyhow!("could not serialize html"))?,
        );
    }
    Ok(html.trim().to_owned())
}

fn find_element_by_id<'a>(element: &'a HtmlElement, id: &str) -> Option<&'a HtmlElement> {
    let id_matches = element
        .attrs
        .0
        .iter()
        .any(|(name, value)| *name == attr::id && value == id);
    if id_matches {
        return Some(element);
    }
    element.children.iter().find_map(|child| match child {
        HtmlNode::Element(el) => find_element_by_id(el, id),
        _ => None,
    })
}

/// the snippet note runs as-is, with an appended context block that finds
/// its snippet metadata, calls the generator, and exports the result
fn build_eval_source(content: &str, args_json: &str, title_args_json: Option<&str>) -> String {
    let escaped = escape_typst_string(args_json);
    // a title generator is only called when title args were provided;
    // otherwise its arg names are reported so the caller can gather them
    let title_info = match title_args_json {
        Some(title_args) => {
            let escaped = escape_typst_string(title_args);
            format!(
                r#"if _brot-title-gen {{ (_brot-title.at(1))(..json(bytes("{escaped}"))) }} else {{ _brot-title }}"#
            )
        }
        None => r#"if _brot-title-gen { (args: _brot-title.at(0)) } else { _brot-title }"#
            .to_owned(),
    };
    format!(
        r#"{content}
#context {{
  let _brot-found = query(metadata).map(_brot-m => _brot-m.value).filter(_brot-v => type(_brot-v) == dictionary and "snippet" in _brot-v)
  assert(_brot-found.len() > 0, message: "no snippet metadata found")
  let _brot-def = _brot-found.first().snippet
  let _brot-args = json(bytes("{escaped}"))
  let _brot-out = if type(_brot-def) == array and _brot-def.len() == 2 and type(_brot-def.at(1)) == function {{
    (_brot-def.at(1))(.._brot-args)
  }} else {{ _brot-def }}
  let _brot-norm = if type(_brot-out) == dictionary {{ _brot-out }} else {{ (content: _brot-out) }}
  assert("content" in _brot-norm, message: "snippet output needs a content key")
  let _brot-title = _brot-norm.at("title", default: none)
  let _brot-title-gen = type(_brot-title) == array and _brot-title.len() == 2 and type(_brot-title.at(1)) == function
  [#metadata((
    title: {title_info},
    selection: _brot-norm.at("selection", default: none),
    text: if type(_brot-norm.content) == str {{ _brot-norm.content }} else {{ none }},
  )) <brot-snippet-result>]
  if type(_brot-norm.content) != str {{
    html.elem("div", attrs: (id: "{OUTPUT_ID}"), _brot-norm.content)
  }}
}}"#
    )
}

fn escape_typst_string(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        match c {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            _ => out.push(c),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn plain_string_snippet() {
        let note = r#"#metadata((snippet: "hello world", keyword: ":hw"))"#;
        let meta = extract_snippet_meta(note).unwrap();
        assert_eq!(meta.keyword.as_deref(), Some(":hw"));
        assert!(meta.arg_names.is_empty());

        let eval = evaluate_snippet(note, &[], None).unwrap();
        assert!(matches!(eval.output, SnippetOutputKind::Text(ref t) if t == "hello world"));
        assert_eq!(eval.title, SnippetTitle::None);
        assert_eq!(eval.selection, None);
    }

    #[test]
    fn generator_with_args_and_selection() {
        let note = r#"
#let greet(name, excited) = (
  title: "greeting for " + name,
  content: "hi " + name + if excited { "!" } else { "." },
  selection: (3, 3 + name.len()),
)
#metadata((snippet: (("string", "boolean"), greet)))
"#;
        let meta = extract_snippet_meta(note).unwrap();
        assert_eq!(meta.arg_names, vec!["string", "boolean"]);

        let eval =
            evaluate_snippet(note, &["\"ada\"".to_owned(), "true".to_owned()], None).unwrap();
        assert!(matches!(eval.output, SnippetOutputKind::Text(ref t) if t == "hi ada!"));
        assert_eq!(
            eval.title,
            SnippetTitle::Text {
                value: "greeting for ada".to_owned()
            }
        );
        assert_eq!(eval.selection, Some((3, Some(6))));
    }

    #[test]
    fn title_generator_is_lazy() {
        let note = r#"
#metadata((snippet: (("string",), name => (
  content: "hi " + name,
  title: (("string",), suffix => "note for " + name + " " + suffix),
))))
"#;
        // without title args the generator is reported, not called
        let eval = evaluate_snippet(note, &["\"ada\"".to_owned()], None).unwrap();
        assert!(matches!(eval.output, SnippetOutputKind::Text(ref t) if t == "hi ada"));
        assert_eq!(
            eval.title,
            SnippetTitle::Generator {
                arg_names: vec!["string".to_owned()]
            }
        );

        let eval = evaluate_snippet(
            note,
            &["\"ada\"".to_owned()],
            Some(&["\"(draft)\"".to_owned()]),
        )
        .unwrap();
        assert_eq!(
            eval.title,
            SnippetTitle::Text {
                value: "note for ada (draft)".to_owned()
            }
        );
    }

    #[test]
    fn content_snippet_renders_html() {
        let note = r#"#metadata((snippet: [*bold* text]))"#;
        let eval = evaluate_snippet(note, &[], None).unwrap();
        let SnippetOutputKind::Html(html) = eval.output else {
            panic!("expected html output");
        };
        assert!(html.contains("<strong>bold</strong>"), "html: {html}");
    }

    #[test]
    fn today_is_current_date() {
        let note = r#"#metadata((snippet: ((), () => datetime.today().display())))"#;
        let eval = evaluate_snippet(note, &[], None).unwrap();
        let SnippetOutputKind::Text(text) = eval.output else {
            panic!("expected text output");
        };
        assert_ne!(text, "2026-01-01");
        assert!(text.starts_with("20"), "date: {text}");
    }
}
