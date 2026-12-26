//! V247b: 手元の一覧（根の下の 1 段のアルバムの `.memoanima`・`.animemo` だけ）。`.kwz`・`.ppm`・控え・一時・付属の絵・
//! 索引・リンク・点で始まるフォルダは入れない（親の決-8・S15）。根が無ければ失敗（外付けを外した等で「全部消えた」にしない）。
use std::collections::BTreeSet;
use std::fs;
use std::io;
use std::path::Path;

use super::{check, chunk};

#[derive(Debug, Clone)]
pub struct File {
    pub album: String,
    pub file: String,
    pub title: String,
    pub size: u64,
    pub sha: String,
    /// "pv6"・"pv5"・"other"
    pub format: String,
    pub meta_id: Option<String>,
}

pub fn is_work_file(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n.ends_with(".memoanima") || n.ends_with(".animemo")
}

/// 一覧から外した場所（リンクになったアルバムと作品・点を付けて隠したアルバム）。ここにあると覚えている作品は「消した」にしない
#[derive(Debug, Default)]
pub struct Blocked {
    albums: BTreeSet<String>,
    files: BTreeSet<(String, String)>,
}
impl Blocked {
    pub fn contains(&self, album: &str, file: &str) -> bool {
        !album.is_empty() && (self.albums.contains(album) || self.files.contains(&(album.to_string(), file.to_string())))
    }
}

/// その名前そのものがリンク（シンボリックリンク・Windows のジャンクション）か。本体（pclib の is_link）と同じ見分け方。
/// クラウドの同期フォルダの「置き場だけのファイル」はリンクと数えない（数えると全部が消えたように見える）
fn is_link(m: &fs::Metadata) -> bool {
    m.file_type().is_symlink()
}

/// 1 本の形式と中の ID（作品を丸ごと展開しない）
fn inspect(path: &Path) -> io::Result<(String, u64, String, Option<String>)> {
    let mut f = fs::File::open(path)?;
    let size = f.metadata()?.len();
    let head = chunk::pv6_head(&mut f, size)?;
    let c = chunk::chunk_reader(&mut f, size)?;
    let (format, meta_id) = match head {
        Some((_, h)) => ("pv6", h.meta.and_then(|m| m.work_id).and_then(|v| v.as_str().map(str::to_string))),
        // PV5 は gzip の JSON が 1 つ（中の ID は読まない）。壊れた PV6（先頭の中身が版 6）や、ほかの物は同期しない
        None => (if check::looks_like_pv5(&mut f)? { "pv5" } else { "other" }, None),
    };
    Ok((format.to_string(), size, c.sha, meta_id))
}

/// アルバム名・ファイル名の順に並べて返す
pub fn scan(root: &Path) -> io::Result<(Vec<File>, Blocked)> {
    if !root.is_dir() {
        return Err(io::Error::new(io::ErrorKind::NotFound, "library root missing"));
    }
    let mut out = Vec::new();
    let mut blocked = Blocked::default();
    for a in fs::read_dir(root)? {
        let a = a?;
        let album = a.file_name().to_string_lossy().to_string();
        let m = fs::symlink_metadata(a.path())?;
        if album.starts_with('.') {
            // 点を付けて隠したアルバム（`.X` があって `X` が無い）の作品は、「消した」にしない
            let shown = album.trim_start_matches('.');
            if !shown.is_empty() && !root.join(shown).exists() {
                blocked.albums.insert(shown.to_string());
            }
            continue;
        }
        if is_link(&m) {
            blocked.albums.insert(album);
            continue;
        }
        if !m.is_dir() {
            continue;
        }
        for e in fs::read_dir(a.path())? {
            let e = e?;
            let file = e.file_name().to_string_lossy().to_string();
            if !is_work_file(&file) {
                continue;
            }
            let m = fs::symlink_metadata(e.path())?;
            if is_link(&m) {
                blocked.files.insert((album.clone(), file));
                continue;
            }
            if !m.is_file() {
                continue;
            }
            let title = Path::new(&file).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
            // 1 本が開けない（ほかの道具が握っている）だけで全部を止めず、その 1 本は何もしない
            let Ok((format, size, sha, meta_id)) = inspect(&e.path()) else {
                blocked.files.insert((album.clone(), file));
                continue;
            };
            out.push(File { album: album.clone(), file, title, size, sha, format, meta_id });
        }
    }
    out.sort_by(|a, b| (&a.album, &a.file).cmp(&(&b.album, &b.file)));
    Ok((out, blocked))
}
