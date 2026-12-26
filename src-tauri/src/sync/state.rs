//! V247b 部B-2: 同期の状態（REQ_sync_p_v1 §5-3）。アカウントごとに 1 つ・原子的に書く・版の番号つき。
//! 読めない・新しい版・ほかのアカウントの物は「無い」と同じ扱い（全部を数え直す）。
//! 場所はライブラリの根からの相対だけ（アルバムの名前とファイルの名前・区切りや絶対の道は受けない）。印は書かない。
use std::collections::BTreeMap;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

pub const VERSION: u32 = 1;

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct State {
    pub version: u32,
    pub account: String,
    /// ライブラリの根の道の指紋（道そのものは書かない）。替わったら、最後に同期した中身を信じない
    #[serde(default)]
    pub root: String,
    pub cursor: Option<String>,
    /// 最後に changes を読み切った時（UNIX 秒）
    pub last_sync: u64,
    /// この時まで送らない（daily_limit・UNIX 秒）
    pub daily_until: u64,
    pub works: BTreeMap<String, Entry>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Entry {
    /// いまの手元の場所（根からの相対・手元に無ければ空）
    pub album: String,
    pub file: String,
    /// その場所のファイルの中の meta.workId（作品の番号と違うことがある＝写し・両方残した物・古い作品）
    pub meta_id: Option<String>,
    /// 最後に同期した姿（無ければ、まだ一度も同期していない）
    pub base: Option<Base>,
    /// サーバーの知っている姿（changes から）
    pub remote: Option<Remote>,
    /// サーバーで消されて手元をゴミ箱へ移した
    pub trashed: bool,
    /// 同期しないアルバムにしていた（戻したとき、手元に無い物は「消した」にしない）
    #[serde(default)]
    pub was_excluded: bool,
    pub mark: Mark,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Base {
    pub rev: u32,
    pub sha: String,
    pub size: u64,
    pub format: String,
    /// 同期したときの手元の名前
    pub album: String,
    pub title: String,
    /// 同期したときのサーバーの名前
    pub remote_album: String,
    pub remote_title: String,
    /// 同期したときのサーバーの塊の並びのハッシュ（前の形の状態には無い）
    #[serde(default)]
    pub blobs: String,
    /// 同期したときのサーバーの `updated_at`（前の形の状態には無い）
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Remote {
    pub rev: u32,
    pub deleted: bool,
    pub format: String,
    pub size: u64,
    pub album: String,
    pub title: String,
    #[serde(default)]
    pub updated_at: String,
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum Mark {
    #[default]
    Pending,
    Synced,
    Sending,
    QuotaBlocked,
    KeptBoth,
    Unsupported,
}

pub fn file_for(dir: &Path, account: &str) -> PathBuf {
    dir.join(format!("sync-state-{}.json", &hex::encode(Sha256::digest(account.as_bytes()))[..16]))
}

/// 相対の 1 段の名前だけ（区切り・上・絶対の道・ドライブは受けない）
pub fn is_plain_name(s: &str) -> bool {
    // `\` と `:` は Windows の区切りとドライブ。Mac・Linux では名前に使える字
    let sep: &[char] = if cfg!(windows) { &['/', '\\', ':', '\0'] } else { &['/', '\0'] };
    !s.is_empty() && s != "." && s != ".." && !s.contains(sep)
}

/// 読む。返りの 2 つ目は「前の状態を使えなかった」（数え直す）
pub fn load(path: &Path, account: &str) -> (State, bool) {
    let fresh = || State { version: VERSION, account: account.to_string(), ..State::default() };
    let Ok(bytes) = fs::read(path) else {
        return (fresh(), path.exists());
    };
    let Ok(mut s) = serde_json::from_slice::<State>(&bytes) else {
        return (fresh(), true);
    };
    if s.version != VERSION || s.account != account {
        return (fresh(), true);
    }
    let had = s.works.len();
    s.works.retain(|_, e| (e.album.is_empty() && e.file.is_empty()) || (is_plain_name(&e.album) && is_plain_name(&e.file)));
    if s.works.len() != had {
        s.cursor = None; // 捨てた作品のサーバーの姿は、初めから読み直す
    }
    (s, false)
}

/// 原子的に書く（tmp → fsync → 名前を替える）
pub fn save(path: &Path, state: &State) -> std::io::Result<()> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = path.with_extension("json.tmp");
    let body = serde_json::to_vec(state)?;
    {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(&body)?;
        f.sync_all()?;
    }
    fs::rename(&tmp, path)
}
