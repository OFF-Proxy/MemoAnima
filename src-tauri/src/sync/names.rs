//! V247b: 受け取った `album`・`title` を、手元のフォルダ名・ファイル名に使える字に直す（ZIP の取り込みと同じ考え＝
//! 使えない字は `_`・後ろの空白と点は落とす・予約の名前は後ろに `_`・空は「同期」）。サーバーの字は書き換えない。
const RESERVED: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];
/// ファイル名の長さの上限（字数）。約束の title は 200 字・拡張子と「 (2)」の分を残す
const MAX_CHARS: usize = 120;

pub fn safe_name(s: &str) -> String {
    let mut out: String = s
        .chars()
        .map(|c| if c.is_control() || "/\\:*?\"<>|".contains(c) { '_' } else { c })
        .take(MAX_CHARS)
        .collect();
    while out.ends_with([' ', '.']) {
        out.pop();
    }
    let out = out.trim_start().to_string();
    let out = if out.starts_with('.') { format!("_{}", &out[1..]) } else { out };
    if out.is_empty() {
        return "同期".to_string();
    }
    let stem = out.split('.').next().unwrap_or("").to_ascii_uppercase();
    if RESERVED.contains(&stem.as_str()) {
        return format!("{out}_");
    }
    out
}
