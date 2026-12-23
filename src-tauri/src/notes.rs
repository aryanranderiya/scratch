use crate::error::{AppError, AppResult};
use crate::models::{Note, NoteMeta};
use chrono::Utc;
use pulldown_cmark::{Event, HeadingLevel, Options, Parser, Tag, TagEnd};
use std::fs;
use std::path::{Path, PathBuf};

const UNTITLED: &str = "Untitled";
const EXCERPT_CHARS: usize = 120;

pub struct NotesStore {
    vault: PathBuf,
}

impl NotesStore {
    pub fn new(vault: PathBuf) -> Self {
        Self { vault }
    }

    fn notes_dir(&self) -> &Path {
        &self.vault
    }

    pub fn ensure(&self) -> AppResult<()> {
        fs::create_dir_all(self.notes_dir())
            .map_err(|e| AppError::Io(format!("create vault: {e}")))?;
        Ok(())
    }

    fn note_path(&self, id: &str) -> PathBuf {
        self.notes_dir().join(format!("{id}.md"))
    }

    fn slug_to_path(&self, slug: &str) -> PathBuf {
        self.notes_dir().join(format!("{slug}.md"))
    }

    pub fn list(&self) -> AppResult<Vec<NoteMeta>> {
        self.ensure()?;
        let mut notes: Vec<NoteMeta> = Vec::new();
        for entry in fs::read_dir(self.notes_dir())
            .map_err(|e| AppError::Io(format!("read vault: {e}")))?
        {
            let entry = entry.map_err(|e| AppError::Io(e.to_string()))?;
            let path = entry.path();
            if path.extension().map(|e| e == "md").unwrap_or(false) {
                if let Some(meta) = self.read_meta(&path)? {
                    notes.push(meta);
                }
            }
        }
        notes.sort_by(|a, b| {
            b.pinned
                .cmp(&a.pinned)
                .then_with(|| {
                    let order = |n: &NoteMeta| n.pin_order.unwrap_or(u32::MAX);
                    order(a).cmp(&order(b))
                })
                .then_with(|| b.updated_at.cmp(&a.updated_at))
        });
        Ok(notes)
    }

    fn read_meta(&self, path: &Path) -> AppResult<Option<NoteMeta>> {
        let content = match fs::read_to_string(path) {
            Ok(c) => c,
            Err(_) => return Ok(None),
        };
        let (meta, body) = parse_note_file(&content, modified_at(path));
        let id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or_default()
            .to_string();
        Ok(Some(NoteMeta {
            id,
            title: meta.title,
            excerpt: excerpt_from_body(&body),
            updated_at: meta.updated_at,
            created_at: meta.created_at,
            pinned: meta.pinned,
            pin_order: meta.pin_order,
        }))
    }

    pub fn get(&self, id: &str) -> AppResult<Note> {
        let path = self.note_path(id);
        let content =
            fs::read_to_string(&path).map_err(|e| AppError::Io(format!("read note {id}: {e}")))?;
        let (meta, body) = parse_note_file(&content, modified_at(&path));
        Ok(Note {
            id: id.to_string(),
            title: meta.title,
            content: body,
            updated_at: meta.updated_at,
            created_at: meta.created_at,
            pinned: meta.pinned,
            pin_order: meta.pin_order,
        })
    }

    pub fn create(&self) -> AppResult<Note> {
        let now = Utc::now().timestamp();
        let slug = format!("untitled-{}", now);
        let mut path = self.slug_to_path(&slug);
        let mut counter = 1;
        while path.exists() {
            path = self.slug_to_path(&format!("{slug}-{counter}"));
            counter += 1;
        }
        let id = path.file_stem().unwrap().to_string_lossy().into_owned();
        let note = Note {
            id,
            title: UNTITLED.into(),
            content: String::new(),
            updated_at: now,
            created_at: now,
            pinned: false,
            pin_order: None,
        };
        self.write(&note)?;
        Ok(note)
    }

    /// Save a note's text. Pins belong to `set_pinned`, so a save that started
    /// before a pin change cannot undo it.
    pub fn save(&self, mut note: Note) -> AppResult<()> {
        if self.note_path(&note.id).exists() {
            let current = self.get(&note.id)?;
            note.pinned = current.pinned;
            note.pin_order = current.pin_order;
        }
        self.write(&note)
    }

    /// Pin exactly these notes, in this order, and unpin every other note.
    pub fn set_pinned(&self, ids: &[String]) -> AppResult<()> {
        for meta in self.list()? {
            let pin_order = ids.iter().position(|id| *id == meta.id).map(|i| i as u32);
            let pinned = pin_order.is_some();
            if meta.pinned != pinned || meta.pin_order != pin_order {
                let note = self.get(&meta.id)?;
                self.write(&Note { pinned, pin_order, ..note })?;
            }
        }
        Ok(())
    }

    pub fn write(&self, note: &Note) -> AppResult<()> {
        self.ensure()?;
        let path = self.note_path(&note.id);
        let content = serialize_note_file(
            &NoteFileMeta {
                title: note.title.clone(),
                created_at: note.created_at,
                updated_at: note.updated_at,
                pinned: note.pinned,
                pin_order: note.pin_order,
            },
            &note.content,
        );
        fs::write(&path, content)
            .map_err(|e| AppError::Io(format!("write note {}: {e}", note.id)))?;
        Ok(())
    }

    pub fn delete(&self, id: &str) -> AppResult<()> {
        let path = self.note_path(id);
        if path.exists() {
            fs::remove_file(&path)
                .map_err(|e| AppError::Io(format!("delete note {id}: {e}")))?;
        }
        Ok(())
    }
}

/// When a note file was last written, for files without our frontmatter.
fn modified_at(path: &Path) -> i64 {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .map(|t| chrono::DateTime::<Utc>::from(t).timestamp())
        .unwrap_or_default()
}

#[derive(Debug, Clone, PartialEq)]
pub struct NoteFileMeta {
    pub title: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub pinned: bool,
    pub pin_order: Option<u32>,
}

/// Split a note file into frontmatter and body. `fallback_time` stands in for
/// timestamps the file does not carry.
pub fn parse_note_file(content: &str, fallback_time: i64) -> (NoteFileMeta, String) {
    let mut meta = NoteFileMeta {
        title: UNTITLED.into(),
        created_at: fallback_time,
        updated_at: fallback_time,
        pinned: false,
        pin_order: None,
    };
    let mut body_start = 0usize;

    let trimmed = content.trim_start();
    if let Some(rest) = trimmed.strip_prefix("---") {
        if let Some(end) = rest.find("\n---") {
            let front = &rest[..end];
            // body begins after the closing delimiter; offset maps `rest` back to `content`
            body_start = (content.len() - trimmed.len()) + 3 + end + 4;
            for line in front.lines() {
                if let Some((k, v)) = line.split_once(':') {
                    let v = v.trim();
                    match k.trim() {
                        "title" => meta.title = unquote(v),
                        "created_at" => meta.created_at = v.parse().unwrap_or(meta.created_at),
                        "updated_at" => meta.updated_at = v.parse().unwrap_or(meta.updated_at),
                        "pinned" => meta.pinned = v.parse().unwrap_or(false),
                        "pin_order" => meta.pin_order = v.parse().ok(),
                        _ => {}
                    }
                }
            }
        }
    }

    let body = content[body_start..].trim_start().to_string();
    if meta.title == UNTITLED {
        if let Some(heading) = body
            .lines()
            .find(|l| l.trim_start().starts_with("# "))
        {
            meta.title = heading
                .trim_start()
                .trim_start_matches("# ")
                .trim()
                .to_string();
        }
    }
    (meta, body)
}

pub fn serialize_note_file(meta: &NoteFileMeta, body: &str) -> String {
    let mut out = format!(
        "---\ntitle: {}\ncreated_at: {}\nupdated_at: {}\npinned: {}\n",
        quote(&meta.title),
        meta.created_at,
        meta.updated_at,
        meta.pinned
    );
    if let Some(order) = meta.pin_order {
        out.push_str(&format!("pin_order: {order}\n"));
    }
    out.push_str("---\n\n");
    out.push_str(body);
    out
}

/// Quote a title that plain YAML would misread. A JSON string is valid YAML.
fn quote(title: &str) -> String {
    let title = title.replace('\n', " ");
    let plain = title.starts_with(char::is_alphanumeric) && !title.contains([':', '#', '"']);
    if plain {
        title
    } else {
        serde_json::Value::from(title).to_string()
    }
}

fn unquote(value: &str) -> String {
    serde_json::from_str(value).unwrap_or_else(|_| value.trim_matches('"').to_string())
}

pub struct MergedNote {
    pub note: (NoteFileMeta, String),
    /// The older text, when both sides rewrote the body.
    pub conflict_copy: Option<(NoteFileMeta, String)>,
}

/// Three-way merge of one note, field by field. The newer side wins a field
/// both sides changed; a losing body is returned as a conflict copy.
pub fn merge_notes(
    base: Option<(NoteFileMeta, String)>,
    ours: (NoteFileMeta, String),
    theirs: (NoteFileMeta, String),
) -> MergedNote {
    fn pick<T: PartialEq>(base: Option<T>, newer: T, older: T) -> T {
        if base.as_ref() == Some(&newer) {
            older
        } else {
            newer
        }
    }

    let (newer, older) = if ours.0.updated_at >= theirs.0.updated_at {
        (ours, theirs)
    } else {
        (theirs, ours)
    };
    let (base_meta, base_body) = base.unzip();
    let both_rewrote = newer.1 != older.1
        && base_body.as_ref() != Some(&newer.1)
        && base_body.as_ref() != Some(&older.1);
    let conflict_copy = both_rewrote.then(|| {
        let meta = NoteFileMeta {
            title: format!("{} (conflict copy)", older.0.title),
            pinned: false,
            pin_order: None,
            ..older.0.clone()
        };
        (meta, older.1.clone())
    });

    let (pinned, pin_order) = pick(
        base_meta.as_ref().map(|m| (m.pinned, m.pin_order)),
        (newer.0.pinned, newer.0.pin_order),
        (older.0.pinned, older.0.pin_order),
    );
    let meta = NoteFileMeta {
        title: pick(base_meta.map(|m| m.title), newer.0.title, older.0.title),
        created_at: newer.0.created_at,
        updated_at: newer.0.updated_at,
        pinned,
        pin_order,
    };
    MergedNote {
        note: (meta, pick(base_body, newer.1, older.1)),
        conflict_copy,
    }
}

/// Plain-text preview of a note: no markdown syntax, link targets or images.
fn excerpt_from_body(body: &str) -> String {
    let mut text = String::new();
    let mut skipping = 0;
    for event in Parser::new_ext(body, Options::ENABLE_TASKLISTS | Options::ENABLE_STRIKETHROUGH) {
        match event {
            Event::Start(Tag::Image { .. } | Tag::Heading { level: HeadingLevel::H1, .. }) => {
                skipping += 1
            }
            Event::End(TagEnd::Image | TagEnd::Heading(HeadingLevel::H1)) => skipping -= 1,
            Event::Text(t) | Event::Code(t) if skipping == 0 => text.push_str(&t),
            Event::SoftBreak | Event::HardBreak | Event::Start(Tag::Item) => text.push(' '),
            Event::End(TagEnd::Paragraph | TagEnd::Heading(_) | TagEnd::Item | TagEnd::CodeBlock) => {
                text.push(' ')
            }
            _ => {}
        }
    }
    let text = text.split_whitespace().collect::<Vec<_>>().join(" ");
    match text.char_indices().nth(EXCERPT_CHARS) {
        Some((end, _)) => format!("{}…", &text[..end]),
        None => text,
    }
}
