//! V247b 部C-2〜5: 段取り。`changes` を状態へ混ぜる → 手元の一覧と ID → 決まり（plan）の手を口に流す。
//! 送るのは「missing を聞く（1000 ずつ）→ 無い塊だけ PUT → commit」。受け取るのは「目録 → 塊 → 組み立てる → 置く」。
//! 1 本ごとに状態を書く（途中で止めても次に続きから・送り終えた塊は missing が覚えている）。
//! 記録に出すのは、道の種類・数・大きさ・断りの語・時間だけ（作品名・アルバム名・場所・ID・ハッシュ・印は出さない＝S12）。
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::Mutex;
use std::time::Instant;

use sha2::{Digest, Sha256};

use super::assemble::{self, Expected};
use super::chunk::{self, Chunked};
use super::names::safe_name;
use super::plan::{self, Action, Input, Local};
use super::scan;
use super::state::{self, Base, Entry, Mark, Remote, State};
use super::transport::{Commit, Error, Manifest, Transport, Work};
use super::{check, ident};

/// 並べて送る塊の数
pub const MAX_PARALLEL_PUT: usize = 4;
/// 頼みと頼みの間（今は rate_limited が来ないので 0）
pub const REQUEST_GAP_MS: u64 = 0;
/// 受け取りの確かめの間（起こすのは次の回）
pub const RECEIVE_INTERVAL_SECS: u64 = 60;
/// busy・rate_limited を送り直し続ける上限
pub const BUSY_MAX_SECS: u64 = 30 * 60;
pub const DEFAULT_RETRY_AFTER: u64 = 60;
/// つながらないときの回数（間は 1・2・4・8・16 秒）
pub const NET_ATTEMPTS: u32 = 6;
/// これより長くつながらなかった端末は changes を初めから読む
pub const LONG_OFFLINE_SECS: u64 = 30 * 86400;
/// conflict のあと、読み直して手を決め直す回数
pub const MAX_ROUNDS: u32 = 3;
pub const MISSING_PAGE: usize = 1000;
/// 両方残すときの、サーバーの版の名前の後ろ
pub const OTHER_SUFFIX: &str = "（別の端末の版）";
/// これだけ以上、しかも半分を超える作品が手元から無くなったら、削除を頼まずに止めて確かめる
pub const MASS_DELETE_MIN: usize = 10;

/// ライブラリ（呼ぶ側が持つ・今ある関数で置く）
pub trait Library {
    fn root(&self) -> &Path;
    /// 新しく置く（在れば次の空いた名前）。返りは (アルバム, ファイル名)
    fn place_new(&mut self, album: &str, title: &str, src: &Path) -> Result<(String, String), String>;
    // ★上書き・名前替え・ゴミ箱の 3 つは、ライブラリのロックの中で「今の中身の SHA-256 が `expect`」を確かめて、そのまま一度に行う。
    //   違えば何もしない（None・false）。確かめと操作の間に利用者の保存が入ると、保存した物を動かしてしまう
    /// 上書き。返りは置いたファイル名
    fn replace(&mut self, album: &str, file: &str, src: &Path, expect: &str) -> Result<Option<String>, String>;
    /// 名前とアルバムを替える（上書きしない）。返りは (アルバム, ファイル名)
    fn rename(&mut self, album: &str, file: &str, new_album: &str, new_title: &str, expect: &str) -> Result<Option<(String, String)>, String>;
    /// ゴミ箱（退避の置き場）へ
    fn trash(&mut self, album: &str, file: &str, expect: &str) -> Result<bool, String>;
}

pub trait Clock: Sync {
    fn now(&self) -> u64;
    fn sleep(&self, secs: u64);
}

pub trait Log: Sync {
    fn line(&self, kind: &str, n: u64, bytes: u64, code: &str, ms: u64);
}

pub struct Config<'a> {
    pub account: &'a str,
    pub state_dir: &'a Path,
    pub temp_dir: &'a Path,
    pub excluded: &'a BTreeSet<String>,
    pub stop: &'a AtomicBool,
    /// この本数の手を打ったら止める（途中で止めるのと同じ）
    pub max_works: Option<usize>,
    /// まとめて無くなった作品の削除を、利用者が確かめた（false なら止めて数だけ返す）
    pub confirm_deletes: bool,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub enum End {
    #[default]
    Done,
    NeedsLogin,
    /// 受け口が閉じている（404）。次の起動まで休む
    Resting,
    Offline,
    Stopped,
    LibraryMissing,
    Failed,
}

#[derive(Debug, Default, Clone, serde::Serialize)]
pub struct Report {
    pub end: End,
    pub uploaded: u64,
    pub names_sent: u64,
    pub downloaded: u64,
    pub adopted: u64,
    pub renamed_local: u64,
    pub trashed: u64,
    pub kept_new: u64,
    pub kept_both: u64,
    pub deleted_remote: u64,
    /// まとめて無くなったので頼まなかった削除の数（利用者に確かめる）
    pub delete_held: u64,
    pub restored: u64,
    pub quota_blocked: u64,
    pub daily_limited: u64,
    pub unsupported: u64,
    pub excluded: u64,
    pub failed: u64,
    pub conflicts: u64,
    pub blobs_sent: u64,
    pub bytes_sent: u64,
    pub blobs_received: u64,
    pub rounds: u32,
    pub state_reset: bool,
    pub library_changed: bool,
}

/// 段取り全体を止める理由
#[derive(Debug, Clone, Copy)]
struct Halt(End);

enum Fail {
    Halt(Halt),
    /// この作品だけ（語）
    Work(Error),
}
impl From<Halt> for Fail {
    fn from(h: Halt) -> Self {
        Fail::Halt(h)
    }
}

struct Wire<'a> {
    clock: &'a dyn Clock,
    log: &'a dyn Log,
    stop: &'a AtomicBool,
    full: bool,
}

/// 記録に出してよい断りの語（約束の errors と、こちらの 3 つ）
const LOG_CODES: [&str; 17] = [
    "invalid_request", "invalid_grant", "invalid_token", "account_unavailable", "rate_limited", "readonly", "pass_required", "conflict", "missing_blobs",
    "too_large", "quota_exceeded", "unsupported_format", "daily_limit", "busy", "not_found", "net", "broken_work",
];

/// 預かりの返事の字をそのまま記録に書かない（名前の形の字も通さない）
fn safe_code(c: &str) -> &'static str {
    LOG_CODES.iter().find(|k| **k == c).copied().unwrap_or("other")
}

/// その場所に本体か控えがある
fn on_disk(root: &Path, album: &str, file: &str) -> bool {
    let dir = root.join(album);
    fs::symlink_metadata(dir.join(file)).is_ok() || fs::symlink_metadata(dir.join(format!("{file}.bak"))).is_ok()
}

/// 大文字・小文字だけ違うフォルダがもうあれば、そちらの字（Windows・Mac では同じフォルダ）
fn actual_album(root: &Path, album: &str) -> String {
    let Ok(rd) = fs::read_dir(root) else { return album.to_string() };
    let names: Vec<String> = rd.flatten().filter(|e| e.path().is_dir()).map(|e| e.file_name().to_string_lossy().to_string()).collect();
    if names.iter().any(|n| n == album) {
        return album.to_string();
    }
    let want = album.to_lowercase();
    names.into_iter().find(|n| n.to_lowercase() == want).unwrap_or_else(|| album.to_string())
}

/// 1 つの頼み。busy・rate_limited は Retry-After のあと同じ頼み（最長 30 分）・つながらなければ間を倍々に・401 は段取りを止める
fn call<R>(w: &Wire, kind: &str, bytes: u64, f: impl Fn() -> super::transport::Result<R>) -> Result<R, Fail> {
    let began = Instant::now();
    let mut waited = 0u64;
    let mut net = 0u32;
    loop {
        if w.stop.load(Ordering::SeqCst) || w.full {
            return Err(Halt(End::Stopped).into());
        }
        if REQUEST_GAP_MS > 0 {
            std::thread::sleep(std::time::Duration::from_millis(REQUEST_GAP_MS));
        }
        let r = f();
        let ms = began.elapsed().as_millis() as u64;
        match r {
            Ok(v) => {
                w.log.line(kind, 1, bytes, "ok", ms);
                return Ok(v);
            }
            Err(Error::Api { code, retry_after, .. }) if code == "busy" || code == "rate_limited" => {
                let wait = retry_after.unwrap_or(DEFAULT_RETRY_AFTER).max(1);
                w.log.line(kind, 1, bytes, safe_code(&code), ms);
                if waited + wait > BUSY_MAX_SECS {
                    return Err(Halt(End::Offline).into());
                }
                waited += wait;
                w.clock.sleep(wait);
            }
            Err(Error::Api { ref code, .. }) if code == "readonly" => {
                w.log.line(kind, 1, bytes, code, ms);
                return Err(Halt(End::Resting).into());
            }
            Err(Error::Api { ref code, .. }) if code == "invalid_token" || code == "account_unavailable" => {
                w.log.line(kind, 1, bytes, code, ms);
                return Err(Halt(End::NeedsLogin).into());
            }
            Err(Error::Net) => {
                w.log.line(kind, 1, bytes, "net", ms);
                net += 1;
                if net >= NET_ATTEMPTS {
                    return Err(Halt(End::Offline).into());
                }
                w.clock.sleep(1u64 << (net - 1));
            }
            Err(e) => {
                let code = match &e {
                    Error::Api { code, .. } => code.clone(),
                    Error::NotFound => "not_found".to_string(),
                    Error::Net => "net".to_string(),
                };
                w.log.line(kind, 1, bytes, safe_code(&code), ms);
                return Err(Fail::Work(e));
            }
        }
    }
}

pub struct Engine<'a, T: Transport, L: Library> {
    t: &'a T,
    lib: &'a mut L,
    clock: &'a dyn Clock,
    log: &'a dyn Log,
    cfg: &'a Config<'a>,
    st: State,
    st_path: PathBuf,
    report: Report,
    done_works: usize,
    /// いま手を打っている作品（両方残す・新しい作品として残すでは新しい番号）。断りの印はこの番号に付ける
    acting: String,
    /// この回のうちにもう 1 回手を決め直す
    again: bool,
    /// 手元から無くなった作品の、前の場所
    gone: HashMap<String, (String, String)>,
    /// この回に読んだ手元の場所
    scanned: HashSet<(String, String)>,
    /// まとめて無くなったので、この回は削除を頼まない
    holding: bool,
}

impl<'a, T: Transport, L: Library> Engine<'a, T, L> {
    pub fn run(t: &'a T, lib: &'a mut L, clock: &'a dyn Clock, log: &'a dyn Log, cfg: &'a Config<'a>) -> Report {
        assemble::cleanup(cfg.temp_dir);
        let st_path = state::file_for(cfg.state_dir, cfg.account);
        let (st, reset) = state::load(&st_path, cfg.account);
        let mut e = Engine { t, lib, clock, log, cfg, st, st_path, report: Report { state_reset: reset, ..Report::default() }, done_works: 0, acting: String::new(), again: false, gone: HashMap::new(), scanned: HashSet::new(), holding: false };
        let end = match e.rounds() {
            Ok(()) => End::Done,
            Err(Halt(end)) => end,
        };
        e.report.end = end;
        if e.save().is_err() && end == End::Done {
            e.report.end = End::Failed;
        }
        e.report
    }

    fn save(&self) -> std::io::Result<()> {
        state::save(&self.st_path, &self.st)
    }
    fn keep(&self) -> Result<(), Halt> {
        // 1 本ごとに書く（途中で止めても次に続きから）
        self.save().map_err(|_| Halt(End::Failed))
    }
    fn check_stop(&self) -> Result<(), Halt> {
        if self.cfg.stop.load(Ordering::SeqCst) || self.cfg.max_works.is_some_and(|m| self.done_works >= m) {
            return Err(Halt(End::Stopped));
        }
        Ok(())
    }

    /// 頼みに要る物だけ（送る糸にも渡す。手元と状態は持たない）
    fn wire(&self) -> Wire<'a> {
        Wire { clock: self.clock, log: self.log, stop: self.cfg.stop, full: self.cfg.max_works.is_some_and(|m| self.done_works >= m) }
    }

    fn call<R>(&self, kind: &str, bytes: u64, f: impl Fn() -> super::transport::Result<R>) -> Result<R, Fail> {
        call(&self.wire(), kind, bytes, f)
    }

    /// 行が要る口（目録・削除・戻す）。404 なら、受け口が開いていることを確かめて、同じ頼みをもう 1 回だけ出す
    /// （確かめる前の間に閉じて開いた形を、「行が無い」と読まない）。それでも 404 なら None
    fn call_row<R>(&self, kind: &str, f: impl Fn() -> super::transport::Result<R>) -> Result<Option<R>, Fail> {
        for _ in 0..2 {
            match self.call(kind, 0, &f) {
                Ok(v) => return Ok(Some(v)),
                Err(Fail::Work(Error::NotFound)) => self.gate_open()?,
                Err(e) => return Err(e),
            }
        }
        Ok(None)
    }

    /// 行が無いと確かめた: 覚えている版を忘れる。手元があれば次の回で新しい作品として送り、無ければ状態から外す
    fn forget_row(&mut self, id: &str, has_local: bool) {
        if !has_local {
            self.st.works.remove(id);
        } else if let Some(e) = self.st.works.get_mut(id) {
            e.remote = None;
            e.base = None;
            e.trashed = false;
        }
        self.again = true;
    }

    /// 作品ごとの口の 404 は、作品の行が無いときも、受け口が閉じているときも同じ形。開いていることを 1 回確かめる
    /// （閉じていれば、何も書き換えずに休む）
    fn gate_open(&self) -> Result<(), Halt> {
        match self.call("status", 0, || self.t.status()) {
            Ok(_) => Ok(()),
            Err(Fail::Halt(h)) => Err(h),
            Err(Fail::Work(Error::NotFound)) => Err(Halt(End::Resting)),
            Err(Fail::Work(_)) => Err(Halt(End::Failed)),
        }
    }

    /// ライブラリのフォルダを替えた・別の写しに向けた: 最後に同期した中身は、この置き場の物ではない。
    /// 消したと読まない（削除を頼まない）・手元とサーバーが違えば両方残す
    fn check_root(&mut self) -> Result<(), Halt> {
        let root = fs::canonicalize(self.lib.root()).map_err(|_| Halt(End::LibraryMissing))?;
        let root = hex::encode(Sha256::digest(root.as_os_str().as_encoded_bytes()))[..16].to_string();
        if !self.st.root.is_empty() && self.st.root != root {
            for e in self.st.works.values_mut() {
                e.base = None;
                e.trashed = false;
            }
            self.report.library_changed = true;
        }
        self.st.root = root;
        Ok(())
    }

    fn rounds(&mut self) -> Result<(), Halt> {
        self.check_root()?;
        let now = self.clock.now();
        if self.st.last_sync != 0 && now.saturating_sub(self.st.last_sync) > LONG_OFFLINE_SECS {
            // 長くつながらなかった: 初めから読み直し、並びに無い作品は「サーバーに無い」（端末の作品は消さない）
            self.st.cursor = None;
            for e in self.st.works.values_mut() {
                e.remote = None;
            }
        }
        for round in 0..MAX_ROUNDS {
            self.report.rounds = round + 1;
            self.pull()?;
            self.keep()?;
            self.again = false;
            let conflicts = self.apply()?;
            if conflicts == 0 && !self.again {
                break;
            }
        }
        self.st.last_sync = self.clock.now();
        Ok(())
    }

    fn pull(&mut self) -> Result<(), Halt> {
        let mut retried = false;
        loop {
            let cur = self.st.cursor.clone();
            let c = match self.call("changes", 0, || self.t.changes(cur.as_deref())) {
                Ok(c) => c,
                Err(Fail::Halt(h)) => return Err(h),
                // 受け口ごとの 404 は「閉じている」
                Err(Fail::Work(Error::NotFound)) => return Err(Halt(End::Resting)),
                // 覚えていた続きの字が使えない: 初めから読み直す
                Err(Fail::Work(Error::Api { ref code, .. })) if code == "invalid_request" && cur.is_some() && !retried => {
                    retried = true;
                    self.st.cursor = None;
                    continue;
                }
                Err(Fail::Work(_)) => return Err(Halt(End::Failed)),
            };
            for w in &c.works {
                if ident::is_work_id(&w.work_id) {
                    let e = self.st.works.entry(w.work_id.clone()).or_default();
                    e.remote = Some(remote_of(w));
                }
            }
            // 続きがあると言いながら字が進まなければ、そこで打ち切る（回り続けない）
            let stuck = cur.as_deref() == Some(c.cursor.as_str());
            self.st.cursor = Some(c.cursor);
            if !c.more || stuck {
                return Ok(());
            }
            self.keep()?;
        }
    }

    /// 手元を読み、手を決めて打つ。返りは conflict の数
    fn apply(&mut self) -> Result<u64, Halt> {
        let (files, blocked) = scan::scan(self.lib.root()).map_err(|_| Halt(End::LibraryMissing))?;
        let found: Vec<ident::Found> = files.iter().map(|f| ident::Found { album: f.album.clone(), file: f.file.clone(), sha: f.sha.clone(), meta_id: f.meta_id.clone(), readable: f.format != "other" }).collect();
        let ids = ident::assign(&found, &self.st.works, ident::random_id);
        // 場所を今のものに（使われなかった作品の場所は空に＝あとで同じ場所にできた別のファイルを、その作品にしない）
        let bound: HashSet<&String> = ids.iter().collect();
        self.scanned = files.iter().map(|f| (f.album.clone(), f.file.clone())).collect();
        self.gone.clear();
        let root = self.lib.root().to_path_buf();
        // 一覧に出ないだけ（リンク・隠したアルバム・保存の途中・開けない）の作品: 場所を残して何もしない
        let mut unseen: HashSet<String> = HashSet::new();
        for (id, e) in self.st.works.iter_mut() {
            if bound.contains(id) || e.file.is_empty() {
                if !bound.contains(id) {
                    e.meta_id = None;
                }
                continue;
            }
            let at = (e.album.clone(), e.file.clone());
            if blocked.contains(&at.0, &at.1) || (!self.scanned.contains(&at) && on_disk(&root, &at.0, &at.1)) {
                unseen.insert(id.clone());
                continue;
            }
            self.gone.insert(id.clone(), at);
            e.album.clear();
            e.file.clear();
            e.meta_id = None;
        }
        let mut local: BTreeMap<String, scan::File> = BTreeMap::new();
        for (f, id) in files.into_iter().zip(ids) {
            let e = self.st.works.entry(id.clone()).or_default();
            e.album = f.album.clone();
            e.file = f.file.clone();
            if f.format != "other" {
                e.meta_id = f.meta_id.clone(); // 読めないファイルでは、覚えている番号を消さない
            }
            local.insert(id, f);
        }
        self.adopt(&mut local)?;
        self.keep()?;

        // 先に全部の手を決める（まとめて消える形を、打つ前に見る）
        let mut plans: Vec<(String, Action)> = Vec::new();
        let mut tracked = 0usize;
        for (id, e) in self.st.works.iter_mut() {
            let lf = local.get(id);
            let album = lf.map(|f| f.album.clone()).or_else(|| e.base.as_ref().map(|b| b.album.clone()));
            // ほかの端末が、同期しないアルバムへ移した物も触らない（手元で移した物は、手元が先）
            let moved_here = lf.is_some_and(|f| e.base.as_ref().is_some_and(|b| b.album != f.album));
            let moved_there = !moved_here
                && e.remote.as_ref().is_some_and(|r| self.cfg.excluded.contains(&safe_name(&r.album)) && e.base.as_ref().is_none_or(|b| b.remote_album != r.album));
            let excluded = album.is_some_and(|a| self.cfg.excluded.contains(&a)) || moved_there;
            if excluded {
                e.was_excluded = true;
            } else if e.was_excluded {
                // 同期しないアルバムにしていた間に手元から無くなった物は「消した」にしない（受け取り直す）
                if lf.is_none() {
                    e.base = None;
                    e.trashed = false;
                }
                e.was_excluded = false;
            }
            if e.base.is_some() && !e.trashed {
                tracked += 1;
            }
            let input = Input {
                local: lf.map(local_of),
                base: e.base.clone(),
                remote: e.remote.clone(),
                trashed: e.trashed,
                excluded: excluded || (lf.is_none() && unseen.contains(id)),
            };
            plans.push((id.clone(), plan::plan_one(&input)));
        }
        // ライブラリが空に見える（別のドライブ・書き戻しの途中）・まとめて無くなった: 削除は確かめてから
        // （手元に無い Recheck は、比べたあとで削除になりうるので数に入れる）
        let deletes = plans.iter().filter(|(id, a)| matches!(a, Action::DeleteRemote { .. }) || (*a == Action::Recheck && !local.contains_key(id))).count();
        let mass = (local.is_empty() && deletes >= 2) || (deletes >= MASS_DELETE_MIN && deletes * 2 > tracked);
        self.holding = mass && !self.cfg.confirm_deletes;
        self.report.delete_held = if self.holding { deletes as u64 } else { 0 };
        let mut conflicts = 0;
        for (id, action) in plans {
            self.check_stop()?;
            if self.holding && matches!(action, Action::DeleteRemote { .. }) {
                continue;
            }
            let lf = local.get(&id);
            self.acting = id.clone();
            match self.act(&id, action, lf.cloned()) {
                Ok(()) => {}
                Err(Fail::Halt(h)) => return Err(h),
                Err(Fail::Work(Error::Api { code, retry_after, server_rev, .. })) => match code.as_str() {
                    "conflict" => {
                        self.report.conflicts += 1;
                        conflicts += 1;
                        // 行ごと無くなっていた（サーバーを戻した・30 日で片付いた）: 覚えている版を忘れて、新しい作品として送る
                        if server_rev == Some(0) {
                            if let Some(e) = self.st.works.get_mut(&self.acting) {
                                e.remote = None;
                                e.base = None;
                                e.trashed = false;
                            }
                        }
                    }
                    "quota_exceeded" => {
                        self.report.quota_blocked += 1;
                        let at = self.acting.clone();
                        self.mark(&at, Mark::QuotaBlocked);
                    }
                    "daily_limit" => {
                        self.report.daily_limited += 1;
                        self.st.daily_until = self.clock.now() + retry_after.unwrap_or(3600);
                    }
                    _ => self.report.failed += 1,
                },
                Err(Fail::Work(Error::NotFound)) => {
                    self.gate_open()?;
                    self.report.failed += 1;
                }
                Err(Fail::Work(_)) => self.report.failed += 1,
            }
            self.keep()?;
        }
        Ok(conflicts)
    }

    /// 状態を失った・別の番号で預けていた同じ中身を、重ねて増やさない・取り違えない: まだ一度も同期していない手元の作品を、
    /// 目録が同じサーバーの作品の番号にする（同じ番号の物を先に。同じ中の ID の写しが 2 つあっても、中身の番号に付く）
    fn adopt(&mut self, local: &mut BTreeMap<String, scan::File>) -> Result<(), Halt> {
        // サーバーが前の時点に戻って版が小さくなった作品も見る: 同じ中身をほかの端末が先に送り直していれば、それに付ける
        let rolled_back = |e: &Entry| matches!((&e.base, &e.remote), (Some(b), Some(r)) if r.rev < b.rev);
        let unsynced: Vec<String> = local.keys().filter(|id| self.st.works.get(*id).is_some_and(|e| e.base.is_none() || rolled_back(e))).cloned().collect();
        let server: Vec<(String, u64)> = self
            .st
            .works
            .iter()
            .filter(|(_, e)| e.base.is_none())
            .filter_map(|(id, e)| e.remote.as_ref().filter(|r| !r.deleted).map(|r| (id.clone(), r.size)))
            .collect();
        if unsynced.is_empty() || server.is_empty() {
            return Ok(());
        }
        let mut lists: HashMap<String, Option<Vec<String>>> = HashMap::new();
        let mut cuts: HashMap<String, Chunked> = HashMap::new();
        let mut chosen: HashMap<String, String> = HashMap::new();
        let mut used: HashSet<String> = HashSet::new();
        for any in [false, true] {
            for id in &unsynced {
                if chosen.contains_key(id) {
                    continue;
                }
                let f = &local[id];
                let cands: Vec<String> = server.iter().filter(|(s, size)| *size == f.size && !used.contains(s) && (any || s == id)).map(|(s, _)| s.clone()).collect();
                if cands.is_empty() {
                    continue;
                }
                if !cuts.contains_key(id) {
                    let Ok(c) = chunk::chunk_file(&self.path_of(&f.album, &f.file)) else { continue };
                    cuts.insert(id.clone(), c);
                }
                let mine: Vec<String> = cuts[id].chunks.iter().map(|x| x.sha.clone()).collect();
                for s in cands {
                    if !lists.contains_key(&s) {
                        let got = match self.call("manifest", 0, || self.t.manifest(&s, None)) {
                            Ok(m) => Some(m.blobs),
                            Err(Fail::Halt(h)) => return Err(h),
                            Err(Fail::Work(_)) => None,
                        };
                        lists.insert(s.clone(), got);
                    }
                    if lists[&s].as_ref() == Some(&mine) {
                        used.insert(s.clone());
                        chosen.insert(id.clone(), s);
                        break;
                    }
                }
            }
        }
        if chosen.is_empty() {
            return Ok(());
        }
        // 番号の付け替え
        let files: Vec<(String, scan::File)> = unsynced.iter().filter_map(|id| local.remove(id).map(|f| (id.clone(), f))).collect();
        for (id, _) in &files {
            if self.st.works.get(id).is_some_and(|e| e.remote.is_none()) {
                self.st.works.remove(id);
            } else if let Some(e) = self.st.works.get_mut(id) {
                e.album.clear();
                e.file.clear();
                e.meta_id = None;
            }
        }
        for (id, f) in files {
            let hit = chosen.get(&id);
            let to = match hit {
                Some(s) => s.clone(),
                None if !used.contains(&id) => id.clone(),
                None => ident::random_id(),
            };
            let synced = hit.is_some();
            let e = self.st.works.entry(to.clone()).or_default();
            e.album = f.album.clone();
            e.file = f.file.clone();
            e.meta_id = f.meta_id.clone();
            if synced {
                let r = e.remote.clone().unwrap_or_default();
                let c = &cuts[&id];
                let blobs: Vec<String> = c.chunks.iter().map(|x| x.sha.clone()).collect();
                e.base = Some(base_of(r.rev, &c.sha, c.size, &f.format, &f.album, &f.title, &r.album, &r.title, &blobs, &r.updated_at));
                e.trashed = false;
                e.mark = Mark::Synced;
                self.report.adopted += 1;
            }
            local.insert(to, f);
        }
        Ok(())
    }

    fn mark(&mut self, id: &str, m: Mark) {
        if let Some(e) = self.st.works.get_mut(id) {
            e.mark = m;
        }
    }

    fn path_of(&self, album: &str, file: &str) -> PathBuf {
        self.lib.root().join(album).join(file)
    }

    fn act(&mut self, id: &str, action: Action, local: Option<scan::File>) -> Result<(), Fail> {
        match action {
            Action::Nothing => {
                // 手元にあって戻っていれば、ゴミ箱の印を下ろす
                if local.is_some() {
                    if let Some(e) = self.st.works.get_mut(id) {
                        e.trashed = false;
                    }
                }
                Ok(())
            }
            Action::Excluded => {
                self.report.excluded += 1;
                Ok(())
            }
            Action::Unsupported => {
                self.report.unsupported += 1;
                self.mark(id, Mark::Unsupported);
                Ok(())
            }
            Action::Upload { base_rev } => {
                let f = local.expect("手元がある");
                if self.upload(id, base_rev, &f)? {
                    self.report.uploaded += 1;
                    self.done_works += 1;
                }
                Ok(())
            }
            Action::SendNames { base_rev } => {
                let f = local.expect("手元がある");
                if self.upload(id, base_rev, &f)? {
                    self.report.names_sent += 1;
                    self.done_works += 1;
                }
                Ok(())
            }
            Action::Download => {
                self.download(id, local)?;
                self.done_works += 1;
                Ok(())
            }
            Action::Reconcile => {
                let f = local.expect("手元がある");
                self.reconcile(id, f)?;
                self.done_works += 1;
                Ok(())
            }
            Action::ToTrash => {
                let f = local.expect("手元がある");
                self.to_trash(id, &f)?;
                self.done_works += 1;
                Ok(())
            }
            Action::KeepAsNew => {
                let f = local.expect("手元がある");
                self.keep_as_new(id, f)?;
                self.done_works += 1;
                Ok(())
            }
            Action::DeleteRemote { base_rev } => {
                // 読んだあとで戻ってきた（保存の途中・ほかの道具）なら、今回は消さない
                if let Some(at) = self.gone.get(id) {
                    if !self.scanned.contains(at) && on_disk(self.lib.root(), &at.0, &at.1) {
                        return Ok(());
                    }
                }
                match self.call_row("delete", || self.t.delete(id, base_rev))? {
                    Some(w) => {
                        if let Some(e) = self.st.works.get_mut(id) {
                            e.remote = Some(remote_of(&w));
                            e.trashed = true;
                            e.mark = Mark::Synced;
                        }
                        self.report.deleted_remote += 1;
                        self.done_works += 1;
                        Ok(())
                    }
                    // もう完全に片付けられている
                    None => {
                        self.forget_row(id, false);
                        Ok(())
                    }
                }
            }
            Action::RestoreRemote => match self.call_row("restore", || self.t.restore(id))? {
                Some(w) => {
                    if let Some(e) = self.st.works.get_mut(id) {
                        e.remote = Some(remote_of(&w));
                        e.trashed = false;
                        // この時点で生きていた、と覚える（このあとサーバーが前の時点に戻って「消された」になっても、ゴミ箱へ移さない）
                        if let Some(b) = e.base.as_mut() {
                            b.updated_at = w.updated_at.clone();
                        }
                    }
                    self.report.restored += 1;
                    self.again = true; // 直していれば、次の回で送る
                    Ok(())
                }
                // ゴミ箱の 30 日を過ぎて片付けられた物を手元で戻した: 新しく送る
                None => {
                    self.forget_row(id, true);
                    Ok(())
                }
            },
            Action::MarkTrashed => {
                if let Some(e) = self.st.works.get_mut(id) {
                    e.trashed = true;
                }
                Ok(())
            }
            Action::Forget => {
                self.st.works.remove(id);
                Ok(())
            }
            Action::Recheck => match self.recheck(id, local.as_ref())? {
                Action::DeleteRemote { .. } if self.holding => Ok(()),
                next => self.act(id, next, local),
            },
        }
    }

    /// 版は同じだが `updated_at` が違う（消した・戻した・サーバーを前の時点に戻した）: 目録の塊の並びを比べて、打つ手を決め直す。
    /// 並びが同じなら、何も受け取らずに `updated_at` を覚え直して今までどおり。違えば、手元を上書きせず・消さず・ゴミ箱へも移さない
    fn recheck(&mut self, id: &str, local: Option<&scan::File>) -> Result<Action, Fail> {
        let m = self.manifest(id)?;
        let entry = self.st.works.get(id).cloned().unwrap_or_default();
        let (b, r) = (entry.base.clone().unwrap_or_default(), entry.remote.clone().unwrap_or_default());
        // 行が無い。生きていると覚えていれば、忘れて送り直す。消された知らせを読んでいれば、今までどおりの手（ゴミ箱へ・戻せる）
        if m.is_none() && !r.deleted {
            self.forget_row(id, local.is_some());
            return Ok(Action::Nothing);
        }
        if m.is_some_and(|m| list_hash(&m.blobs) != b.blobs) {
            // 手元があれば比べて両方残す（消されていれば、手元は新しい作品に）・無ければ受け取る
            return Ok(if local.is_some() { Action::Reconcile } else { Action::Download });
        }
        let seen = Base { updated_at: r.updated_at.clone(), ..b };
        if let Some(e) = self.st.works.get_mut(id) {
            e.base = Some(seen.clone());
        }
        Ok(plan::plan_one(&Input { local: local.map(local_of), base: Some(seen), remote: Some(r), trashed: entry.trashed, excluded: false }))
    }

    /// 手元の作品を送る。送らなかった（今日は送れない・壊れている・読んでいる間に変わった）なら false
    fn upload(&mut self, id: &str, base_rev: u32, f: &scan::File) -> Result<bool, Fail> {
        if self.st.daily_until > self.clock.now() {
            self.report.daily_limited += 1;
            self.mark(id, Mark::Pending);
            return Ok(false);
        }
        let path = self.path_of(&f.album, &f.file);
        // .kwz・.ppm・壊れた物はここでも断る（一覧で外しているが、送る道の入口でも見る）
        if !plan::syncable(&f.format) || !scan::is_work_file(&f.file) || !check::verify(&path, &f.format).unwrap_or(false) {
            self.report.unsupported += 1;
            self.mark(id, Mark::Unsupported);
            return Ok(false);
        }
        let c = chunk::chunk_file(&path).map_err(|_| Fail::Work(Error::Net))?;
        if c.sha != f.sha {
            return Ok(false); // 読んでいる間に書き換わった。次に
        }
        self.mark(id, Mark::Sending);
        let entry = self.st.works.get(id).cloned().unwrap_or_default();
        // 名前: 手元で替えた（または同期したことがない）ときは手元の名前、そうでなければサーバーの名前を保つ
        let (album, title) = match (&entry.base, &entry.remote) {
            (Some(b), Some(r)) if b.album == f.album && b.title == f.title => (r.album.clone(), r.title.clone()),
            _ => (f.album.clone(), f.title.clone()),
        };
        let body = Commit {
            base_rev,
            rev: base_rev + 1,
            format: f.format.clone(),
            blobs: c.chunks.iter().map(|x| x.sha.clone()).collect(),
            size: c.size,
            title: clip(&title, 200),
            album: clip(&album, 500),
        };
        let w = self.send(id, &path, &c, &body)?;
        if let Some(e) = self.st.works.get_mut(id) {
            e.base = Some(base_of(w.rev, &c.sha, c.size, &f.format, &f.album, &f.title, &w.album, &w.title, &body.blobs, &w.updated_at));
            e.remote = Some(remote_of(&w));
            e.trashed = false;
            if e.mark != Mark::KeptBoth {
                e.mark = Mark::Synced;
            }
        }
        Ok(true)
    }

    fn send(&mut self, id: &str, path: &Path, c: &Chunked, body: &Commit) -> Result<Work, Fail> {
        let mut wanted: Vec<String> = unique(&body.blobs);
        for _ in 0..3 {
            let mut missing = Vec::new();
            for page in wanted.chunks(MISSING_PAGE) {
                let m = self.call("missing", 0, || self.t.blobs_missing(page))?;
                missing.extend(m);
            }
            self.put(path, c, &missing)?;
            match self.call("commit", 0, || self.t.commit(id, body)) {
                Ok(w) => return Ok(w),
                Err(Fail::Work(Error::Api { code, missing, .. })) if code == "missing_blobs" => {
                    wanted = missing; // 言われた塊を送ってから、同じ commit を送り直す
                }
                Err(e) => return Err(e),
            }
        }
        Err(Fail::Work(Error::Api { code: "missing_blobs".into(), retry_after: None, missing: Vec::new(), server_rev: None }))
    }

    /// 無い塊を、並べて 4 本まで送る
    fn put(&mut self, path: &Path, c: &Chunked, missing: &[String]) -> Result<(), Fail> {
        if missing.is_empty() {
            return Ok(());
        }
        let need: HashSet<&str> = missing.iter().map(String::as_str).collect();
        let mut seen = HashSet::new();
        let todo: Vec<&chunk::Chunk> = c.chunks.iter().filter(|x| need.contains(x.sha.as_str()) && seen.insert(x.sha.as_str())).collect();
        let next = AtomicUsize::new(0);
        let first: Mutex<Option<Fail>> = Mutex::new(None);
        let sent = Mutex::new((0u64, 0u64));
        let file = path.to_path_buf();
        let (w, t) = (self.wire(), self.t);
        std::thread::scope(|s| {
            for _ in 0..MAX_PARALLEL_PUT.min(todo.len()) {
                s.spawn(|| {
                    let r = (|| -> Result<(), Fail> {
                        let mut f = fs::File::open(&file).map_err(|_| Fail::Work(Error::Net))?;
                        loop {
                            let i = next.fetch_add(1, Ordering::SeqCst);
                            let Some(x) = todo.get(i) else { return Ok(()) };
                            if first.lock().unwrap().is_some() {
                                return Ok(());
                            }
                            let mut buf = vec![0u8; x.len as usize];
                            f.seek(SeekFrom::Start(x.offset)).map_err(|_| Fail::Work(Error::Net))?;
                            f.read_exact(&mut buf).map_err(|_| Fail::Work(Error::Net))?;
                            call(&w, "put", buf.len() as u64, || t.blob_put(&x.sha, &buf))?;
                            let mut n = sent.lock().unwrap();
                            n.0 += 1;
                            n.1 += buf.len() as u64;
                        }
                    })();
                    if let Err(e) = r {
                        let mut slot = first.lock().unwrap();
                        if slot.is_none() {
                            *slot = Some(e);
                        }
                    }
                });
            }
        });
        let (n, bytes) = *sent.lock().unwrap();
        self.report.blobs_sent += n;
        self.report.bytes_sent += bytes;
        match first.into_inner().unwrap() {
            Some(e) => Err(e),
            None => Ok(()),
        }
    }

    /// 目録と塊を受け取り、一時のファイルに組み立てる
    fn fetch(&mut self, id: &str, m: &Manifest) -> Result<(PathBuf, Chunked), Fail> {
        let tag = ident::random_id();
        let t = self.t;
        let mut received = 0u64;
        let want = Expected { blobs: &m.blobs, size: m.size, format: &m.format };
        let done = assemble::assemble(self.cfg.temp_dir, &tag, &want, |h| -> Result<Vec<u8>, Fail> {
            let b = self.call("get", 0, || t.blob_get(h))?;
            received += 1;
            Ok(b)
        });
        self.report.blobs_received += received;
        let _ = id;
        let path = match done {
            Ok(p) => p,
            Err(assemble::Error::Fetch(e)) => return Err(e),
            Err(_) => return Err(Fail::Work(Error::Net)),
        };
        // 塊と大きさが合っても、中身が作品として壊れていれば置かない
        if !check::verify(&path, &m.format).unwrap_or(false) {
            let _ = fs::remove_file(&path);
            return Err(Fail::Work(Error::Api { code: "broken_work".into(), retry_after: None, missing: Vec::new(), server_rev: None }));
        }
        let c = chunk::chunk_file(&path).map_err(|_| Fail::Work(Error::Net))?;
        Ok((path, c))
    }

    /// 目録。行が無ければ None
    fn manifest(&self, id: &str) -> Result<Option<Manifest>, Fail> {
        self.call_row("manifest", || self.t.manifest(id, None))
    }

    fn download(&mut self, id: &str, local: Option<scan::File>) -> Result<(), Fail> {
        let Some(m) = self.manifest(id)? else {
            self.forget_row(id, local.is_some());
            return Ok(());
        };
        let (tmp, c) = self.fetch(id, &m)?;
        let r = self.put_in_library(id, local, &m, &tmp, &c);
        let _ = fs::remove_file(&tmp);
        r?;
        self.report.downloaded += 1;
        Ok(())
    }

    /// 組み立てた物を手元へ。手元があるのは「最後に同期した中身のまま」のときだけ上書き
    fn put_in_library(&mut self, id: &str, local: Option<scan::File>, m: &Manifest, tmp: &Path, c: &Chunked) -> Result<(), Fail> {
        let entry = self.st.works.get(id).cloned().unwrap_or_default();
        let r = entry.remote.clone().unwrap_or_default();
        let io = |_: String| Fail::Work(Error::Net);
        let (album, file) = match &local {
            Some(f) => {
                let b = entry.base.clone().unwrap_or_default();
                let mut at = (f.album.clone(), f.file.clone());
                // 手元で名前を替えていなくて、サーバーで替わっていれば、手元も替える
                let local_renamed = f.album != b.album || f.title != b.title;
                let remote_renamed = r.album != b.remote_album || r.title != b.remote_title;
                if !local_renamed && remote_renamed {
                    let to = safe_name(&r.album);
                    let to = if to.to_lowercase() == at.0.to_lowercase() { at.0.clone() } else { actual_album(self.lib.root(), &to) };
                    at = match self.lib.rename(&at.0, &at.1, &to, &safe_name(&r.title), &f.sha).map_err(io)? {
                        Some(n) => n,
                        None => return Err(changed_under_us()),
                    };
                    at.0 = actual_album(self.lib.root(), &at.0);
                    // 移した先を先に覚える（このあと上書きを断られても、同じ作品のまま）
                    if let Some(e) = self.st.works.get_mut(id) {
                        e.album = at.0.clone();
                        e.file = at.1.clone();
                    }
                    self.report.renamed_local += 1;
                }
                if c.sha != f.sha {
                    match self.lib.replace(&at.0, &at.1, tmp, &b.sha).map_err(io)? {
                        Some(name) => at.1 = name,
                        None => return Err(changed_under_us()),
                    }
                }
                at
            }
            None => {
                let (a, f) = self.lib.place_new(&safe_name(&r.album), &safe_name(&r.title), tmp).map_err(io)?;
                (actual_album(self.lib.root(), &a), f)
            }
        };
        let title = stem(&file);
        let meta = read_meta(tmp);
        if let Some(e) = self.st.works.get_mut(id) {
            e.base = Some(base_of(m.rev, &c.sha, c.size, &m.format, &album, &title, &r.album, &r.title, &m.blobs, &r.updated_at));
            e.album = album;
            e.file = file;
            e.meta_id = meta;
            e.trashed = false;
            e.mark = Mark::Synced;
        }
        Ok(())
    }

    /// 手元とサーバーの中身を比べる（同じなら同期済み・違えば両方残す）
    fn reconcile(&mut self, id: &str, f: scan::File) -> Result<(), Fail> {
        let entry = self.st.works.get(id).cloned().unwrap_or_default();
        let r = entry.remote.clone().unwrap_or_default();
        let Some(m) = self.manifest(id)? else {
            self.forget_row(id, true);
            return Ok(());
        };
        let path = self.path_of(&f.album, &f.file);
        let c = chunk::chunk_file(&path).map_err(|_| Fail::Work(Error::Net))?;
        let mine: Vec<String> = c.chunks.iter().map(|x| x.sha.clone()).collect();
        let mut fetched = None;
        let same = if mine == m.blobs {
            true
        } else if c.size == m.size {
            // 切り方が違う端末かもしれない。組み立てて中身で比べる
            let got = self.fetch(id, &m)?;
            let same = got.1.sha == c.sha;
            fetched = Some(got);
            same
        } else {
            false
        };
        if same {
            if let Some((tmp, _)) = fetched {
                let _ = fs::remove_file(tmp);
            }
            if r.deleted {
                return self.to_trash(id, &f);
            }
            let (album, title) = entry.base.as_ref().map(|b| (b.album.clone(), b.title.clone())).unwrap_or((f.album.clone(), f.title.clone()));
            if let Some(e) = self.st.works.get_mut(id) {
                e.base = Some(base_of(m.rev, &c.sha, c.size, &m.format, &album, &title, &r.album, &r.title, &m.blobs, &r.updated_at));
                e.trashed = false;
                e.mark = Mark::Synced;
            }
            self.report.adopted += 1;
            return Ok(());
        }
        if r.deleted {
            if let Some((tmp, _)) = fetched {
                let _ = fs::remove_file(tmp);
            }
            return self.keep_as_new(id, f);
        }
        // 両方残す: サーバーの版を別の名前で受け取り（番号はそのまま）、手元の版は新しい番号で送る
        let (tmp, rc) = match fetched {
            Some(x) => x,
            None => self.fetch(id, &m)?,
        };
        let title = safe_name(&format!("{}{}", r.title, OTHER_SUFFIX));
        let into = safe_name(&r.album);
        let into = if self.cfg.excluded.contains(&into) { f.album.clone() } else { into };
        let placed = self.lib.place_new(&into, &title, &tmp).map_err(|_| Fail::Work(Error::Net));
        let meta = read_meta(&tmp);
        let _ = fs::remove_file(&tmp);
        let (album, file) = placed?;
        let album = actual_album(self.lib.root(), &album);
        let new_id = ident::random_id();
        self.st.works.insert(new_id.clone(), Entry { album: f.album.clone(), file: f.file.clone(), meta_id: f.meta_id.clone(), mark: Mark::KeptBoth, ..Entry::default() });
        if let Some(e) = self.st.works.get_mut(id) {
            e.base = Some(base_of(m.rev, &rc.sha, rc.size, &m.format, &album, &stem(&file), &r.album, &r.title, &m.blobs, &r.updated_at));
            e.album = album;
            e.file = file;
            e.meta_id = meta;
            e.trashed = false;
            e.mark = Mark::KeptBoth;
        }
        self.report.kept_both += 1;
        self.keep()?;
        self.acting = new_id.clone();
        self.upload(&new_id, 0, &f)?;
        Ok(())
    }

    fn to_trash(&mut self, id: &str, f: &scan::File) -> Result<(), Fail> {
        // 上書きと同じく、読んだときのままのときだけ移す（断られたら次の回に決め直す）
        if !self.lib.trash(&f.album, &f.file, &f.sha).map_err(|_| Fail::Work(Error::Net))? {
            return Ok(());
        }
        if let Some(e) = self.st.works.get_mut(id) {
            e.trashed = true;
            e.album.clear();
            e.file.clear();
            e.mark = Mark::Synced;
        }
        self.report.trashed += 1;
        Ok(())
    }

    /// サーバーで消されたが手元は直した → 手元を新しい作品として残す（消した側の版はサーバーのゴミ箱に残る）
    fn keep_as_new(&mut self, id: &str, f: scan::File) -> Result<(), Fail> {
        let new_id = ident::random_id();
        self.st.works.insert(new_id.clone(), Entry { album: f.album.clone(), file: f.file.clone(), meta_id: f.meta_id.clone(), mark: Mark::KeptBoth, ..Entry::default() });
        if let Some(e) = self.st.works.get_mut(id) {
            e.trashed = true;
            e.album.clear();
            e.file.clear();
        }
        self.report.kept_new += 1;
        self.keep()?;
        self.acting = new_id.clone();
        self.upload(&new_id, 0, &f)?;
        Ok(())
    }
}

/// 手元の中身が読んだときと違った: この回は手を打たず、読み直して決め直す
fn changed_under_us() -> Fail {
    Fail::Work(Error::Api { code: "conflict".into(), retry_after: None, missing: Vec::new(), server_rev: None })
}

fn remote_of(w: &Work) -> Remote {
    Remote { rev: w.rev, deleted: w.deleted_at.is_some(), format: w.format.clone(), size: w.size, album: w.album.clone(), title: w.title.clone(), updated_at: w.updated_at.clone() }
}

fn local_of(f: &scan::File) -> Local {
    Local { album: f.album.clone(), title: f.title.clone(), sha: f.sha.clone(), format: f.format.clone() }
}

/// 塊の並びを 1 つの字に（状態には並びそのものを持たない）
fn list_hash(blobs: &[String]) -> String {
    hex::encode(Sha256::digest(blobs.join("\n").as_bytes()))
}

#[allow(clippy::too_many_arguments)]
fn base_of(rev: u32, sha: &str, size: u64, format: &str, album: &str, title: &str, remote_album: &str, remote_title: &str, blobs: &[String], updated_at: &str) -> Base {
    Base { rev, sha: sha.to_string(), size, format: format.to_string(), album: album.to_string(), title: title.to_string(), remote_album: remote_album.to_string(), remote_title: remote_title.to_string(), blobs: list_hash(blobs), updated_at: updated_at.to_string() }
}

fn unique(v: &[String]) -> Vec<String> {
    let mut seen = HashSet::new();
    v.iter().filter(|x| seen.insert(x.as_str())).cloned().collect()
}

fn clip(s: &str, max: usize) -> String {
    s.chars().take(max).collect()
}

fn stem(file: &str) -> String {
    Path::new(file).file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default()
}

fn read_meta(path: &Path) -> Option<String> {
    let mut f = fs::File::open(path).ok()?;
    let size = f.metadata().ok()?.len();
    let (_, head) = chunk::pv6_head(&mut f, size).ok()??;
    head.meta.and_then(|m| m.work_id).and_then(|v| v.as_str().map(str::to_string))
}
