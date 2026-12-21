use serde::Deserialize;
use tauri::State;

use crate::db::{
    models::{Note, NoteFormat},
    now_iso,
};
use crate::AppState;

fn state_err<E: std::fmt::Display>(e: E) -> String {
    e.to_string()
}

#[tauri::command]
pub fn list_notes(
    state: State<'_, AppState>,
    category_id: Option<String>,
) -> Result<Vec<Note>, String> {
    Ok(state.storage.list_notes(category_id.as_deref()))
}

#[tauri::command]
pub fn get_note(state: State<'_, AppState>, id: String) -> Result<Note, String> {
    state.storage.get_note(&id).map_err(state_err)
}

/// Resolve the note in the vault; the WebView never supplies a command or path.
#[tauri::command]
pub fn open_note_native(state: State<'_, AppState>, id: String, reveal: bool) -> Result<(), String> {
    let root = state.storage.vault_root().canonicalize().map_err(state_err)?;
    let relative = state.storage.relative_note_path(&id).ok_or("未找到笔记文件")?;
    let path = root.join(relative).canonicalize().map_err(state_err)?;
    if !path.starts_with(&root) || !path.is_file() || path.extension().and_then(|s| s.to_str()) != Some("md") {
        return Err("仅支持笔记库中的 Markdown 文件".into());
    }
    #[cfg(windows)]
    {
        use std::process::Command;
        // Older shell handlers do not understand Windows extended path prefixes.
        let plain = path.to_str().ok_or("文件路径无效")?;
        let plain = plain.strip_prefix(r"\\?\").unwrap_or(plain);
        let mut command = if reveal {
            let mut cmd = Command::new("explorer.exe");
            cmd.arg("/select,");
            cmd
        } else {
            let mut candidates = Vec::new();
            if let Some(dir) = std::env::var_os("LOCALAPPDATA") {
                candidates.push(std::path::PathBuf::from(dir).join(r"Programs\ArcMD\ArcMD.exe"));
            }
            if let Some(dir) = std::env::var_os("ProgramFiles") {
                candidates.push(std::path::PathBuf::from(dir).join(r"ArcMD\ArcMD.exe"));
            }
            candidates.push(std::path::PathBuf::from(r"D:\ArcMD\ArcMD.exe"));
            Command::new(candidates.into_iter().find(|p| p.is_file()).ok_or("未找到 ArcMD，请先安装 ArcMD")?)
        };
        let mut child = command.arg(plain).spawn().map_err(state_err)?;
        std::thread::spawn(move || { let _ = child.wait(); });
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = reveal;
        Err("原生窗口入口目前仅支持 Windows".into())
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteInput {
    #[serde(alias = "category_id")]
    pub category_id: Option<String>,
    pub title: String,
    pub format: NoteFormat,
    #[serde(default)]
    pub content: String,
    #[serde(default)]
    pub tags: Vec<String>,
    /// 载入时看到的磁盘修改时间；与磁盘不一致则拒绝覆盖（外部 Agent 改过）
    #[serde(default, alias = "expected_modified")]
    pub expected_modified: Option<String>,
}

#[tauri::command]
pub fn create_note(state: State<'_, AppState>, input: NoteInput) -> Result<Note, String> {
    let now = now_iso();
    let note = Note {
        id: uuid::Uuid::new_v4().to_string(),
        category_id: input.category_id,
        title: input.title,
        format: input.format,
        content: input.content,
        tags: input.tags,
        created_at: now.clone(),
        updated_at: now,
        modified: String::new(),
    };
    state.storage.insert_note(note).map_err(state_err)
}

#[tauri::command]
pub fn update_note(
    state: State<'_, AppState>,
    id: String,
    input: NoteInput,
) -> Result<Note, String> {
    state
        .storage
        .update_note(
            &id,
            Some(input.category_id),
            Some(input.title),
            Some(input.format),
            Some(input.content),
            Some(input.tags),
            input.expected_modified,
        )
        .map_err(state_err)
}

#[tauri::command]
pub fn delete_note(state: State<'_, AppState>, id: String) -> Result<(), String> {
    state.storage.delete_note(&id).map_err(state_err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frontend_save_preserves_category_and_conflict_token() {
        let input: NoteInput = serde_json::from_value(serde_json::json!({
            "categoryId": "work",
            "title": "会议笔记",
            "format": "markdown",
            "content": "保留正文",
            "tags": ["会议"],
            "expectedModified": "1728950000123"
        }))
        .unwrap();
        assert_eq!(input.category_id.as_deref(), Some("work"));
        assert_eq!(input.expected_modified.as_deref(), Some("1728950000123"));
        assert_eq!(input.content, "保留正文");
    }

    #[test]
    fn frontend_can_move_a_note_back_to_unassigned() {
        let input: NoteInput = serde_json::from_value(serde_json::json!({
            "categoryId": null, "title": "笔记", "format": "plain"
        }))
        .unwrap();
        assert_eq!(input.category_id, None);
    }

    #[test]
    fn legacy_snake_case_inputs_remain_supported() {
        let input: NoteInput = serde_json::from_value(serde_json::json!({
            "category_id": "work", "expected_modified": "123",
            "title": "笔记", "format": "markdown"
        }))
        .unwrap();
        assert_eq!(input.category_id.as_deref(), Some("work"));
        assert_eq!(input.expected_modified.as_deref(), Some("123"));
    }
}
