//! V231 (M-4・REQ_mobile_m4_io.md §6・指示書 ■3 の B): 出し入れの iOS のネイティブとのつなぎ。
//!
//! ★ネイティブ（Objective-C）は `src-tauri/ios-extra/MAIo.m`（scripts/mobile_build.ts が gen/apple へ当てる・Cargo の依存なし）。
//!  Rust → ネイティブ: 共有・選ぶ・「このアプリで開く」の許可の範囲で写す・AAC の符号化（`extern "C"`・iOS の cfg の中だけ）。
//!  ネイティブ → Rust: 選ばれて一時の場所の外（アプリの tmp）に写った物を、門番を通して一時の場所（`memoanima-io/in/<名札>/`）へ写す
//!  （`ma_rs_io_take`）。JS へ返るのは名札・名前・大きさだけ（パスを返さない＝IO25）。
//! ★中身の決まり（JSON を読んで写す・受け取りを 2 回入れない）は cfg の外に置いて cargo test で回す（io_tests の V231 の節）。
//! ★記録に名前・パス・URL を書かない（W-10）。通信しない（IO17）。

use super::iotmp::{self, InItem, IoDirs};
use serde::Deserialize;
use std::path::Path;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// アプリのキャッシュの下の一時の場所（起動のとき 1 回だけ決める＝ネイティブの呼び戻しには AppHandle が無い）
static IO: OnceLock<IoDirs> = OnceLock::new();

pub fn init(io: IoDirs) {
    let _ = IO.set(io);
}

pub fn io() -> Option<&'static IoDirs> {
    IO.get()
}

#[derive(Deserialize)]
struct Picked {
    path: String,
    #[serde(default)]
    name: String,
}

/// ★ネイティブが写した物の一覧（`[{"path":…,"name":…}]`）を一時の場所へ写し、InItem[] の JSON を返す。写せなかったものは入れない
/// （門番を超えた・読めない）。壊れた JSON は空の一覧
pub fn take_json(io: &IoDirs, json: &str, recv: bool) -> String {
    let list: Vec<Picked> = serde_json::from_str(json).unwrap_or_default();
    let mut out: Vec<InItem> = Vec::new();
    for p in list {
        if let Ok(it) = iotmp::in_put_file(io, &p.name, Path::new(&p.path), recv) {
            out.push(it);
        }
    }
    serde_json::to_string(&out).unwrap_or_else(|_| "[]".to_string())
}

/// ★1 回の受け取りで 2 回入らない: 同じ URL が短い間（5 秒）に 2 回来たら（起動の知らせと開いたときの知らせが重なる）2 回目は捨てる
pub struct OpenedDedup {
    seen: Mutex<Vec<(String, Instant)>>,
}
impl OpenedDedup {
    pub const fn new() -> Self {
        OpenedDedup { seen: Mutex::new(Vec::new()) }
    }
    /// 初めて（か 5 秒より前に来たもの）なら true
    pub fn first(&self, url: &str, now: Instant) -> bool {
        let mut g = match self.seen.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        g.retain(|(_, t)| now.saturating_duration_since(*t) < Duration::from_secs(5));
        if g.iter().any(|(u, _)| u == url) {
            return false;
        }
        g.push((url.to_string(), now));
        true
    }
    /// ★V232: 写せなかった URL を控えから外す（同じ受け取りがすぐもう一度来たら、捨てずに写し直す）
    pub fn forget(&self, url: &str) {
        let mut g = match self.seen.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        g.retain(|(u, _)| u != url);
    }
}

/// ★OS がこのアプリの `Documents/Inbox/` に作った写し（メールの添付・AirDrop など「その場で開けない」受け取り）か。写したあと消してよいのは
/// これだけ（元のファイルではなく OS の写し。残すと `Documents` の下に「Inbox」のアルバムとして出る）。リンクを辿らず、字の上で中にあるか
pub fn is_os_inbox_copy(file: &Path, documents: &Path) -> bool {
    let inbox = documents.join("Inbox");
    file != inbox && file.starts_with(&inbox) && !file.components().any(|c| matches!(c, std::path::Component::ParentDir))
}

/// ★V232: 消す前に、ディスクの上でも確かめる。字の上で Inbox の中・ファイルそのものはリンクでない普通のファイル・
/// 親のフォルダの本当の場所（リンクを解いた先）が Inbox の本当の場所の中。どれかが違えば消さない（親がリンクで外を指すと、その先の元のファイルを消してしまう）
pub fn is_os_inbox_copy_on_disk(file: &Path, documents: &Path) -> bool {
    if !is_os_inbox_copy(file, documents) {
        return false;
    }
    let inbox_path = documents.join("Inbox");
    let facts = InboxFacts {
        file_is_regular: std::fs::symlink_metadata(file).map(|m| m.file_type().is_file()).unwrap_or(false),
        inbox_is_real_dir: std::fs::symlink_metadata(&inbox_path).map(|m| m.file_type().is_dir()).unwrap_or(false),
        canon_inbox: std::fs::canonicalize(&inbox_path).ok(),
        canon_docs: std::fs::canonicalize(documents).ok(),
        canon_parent: file.parent().and_then(|p| std::fs::canonicalize(p).ok()),
    };
    inbox_copy_rule(&facts)
}

/// ★V232: Inbox の写しを消してよいかの決まりに要る、ディスクの上の事実（集めるのは is_os_inbox_copy_on_disk・決まりは inbox_copy_rule）
pub struct InboxFacts {
    /// ファイルそのものがリンクでない普通のファイル
    pub file_is_regular: bool,
    /// Documents/Inbox そのものがリンクでないフォルダ
    pub inbox_is_real_dir: bool,
    pub canon_inbox: Option<std::path::PathBuf>,
    pub canon_docs: Option<std::path::PathBuf>,
    pub canon_parent: Option<std::path::PathBuf>,
}

/// ★V232（2 回目のレビュー）: 消してよいのは、普通のファイルで・Inbox そのものがリンクでなく（Inbox の本当の場所は Documents の本当の場所の下の
/// 「Inbox」）・親のフォルダの本当の場所が Inbox の本当の場所の中のときだけ。どれかが分からなければ消さない（ディスクを読まない純関数＝どの OS でも試せる）
pub fn inbox_copy_rule(f: &InboxFacts) -> bool {
    if !f.file_is_regular || !f.inbox_is_real_dir {
        return false;
    }
    let (Some(inbox), Some(docs), Some(parent)) = (&f.canon_inbox, &f.canon_docs, &f.canon_parent) else { return false };
    *inbox == docs.join("Inbox") && parent.starts_with(inbox)
}

/// ★V232: 「このアプリで開く」の 1 件。`copy` が名札のフォルダの一時の名前へ写す（戻り: 大きさ・-2＝門番を超える・ほかの負＝読めない）。
/// 写せたときだけ受け取りの印を付け、そのときだけ OS が Documents/Inbox に作った写しを消す（元のファイルではない・リンクを辿らない）。
/// 写せなかったら OS の写しは残す（もう一度受け取れるように）。戻り: 写せたか
pub fn receive_one(io: &IoDirs, name: &str, file: Option<&Path>, documents: Option<&Path>, copy: impl FnOnce(&Path) -> i64) -> bool {
    let ok = iotmp::in_put_with(io, name, true, |tmp| match copy(tmp) {
        -2 => Err(super::Refusal(super::code::TOO_LARGE)),
        n if n < 0 => Err(super::Refusal(super::code::TARGET_MISSING)),
        _ => Ok(()),
    })
    .is_ok();
    if ok {
        if let (Some(f), Some(docs)) = (file, documents) {
            if is_os_inbox_copy_on_disk(f, docs) {
                let _ = std::fs::remove_file(f);
            }
        }
    }
    ok
}

/// AAC-LC の頭の情報（AudioSpecificConfig・2 バイト）。sampleRate が表に無ければ None
pub fn aac_lc_asc(sample_rate: u32, channels: u32) -> Option<[u8; 2]> {
    const RATES: [u32; 13] = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];
    let idx = RATES.iter().position(|&r| r == sample_rate)? as u16;
    if !(1..=2).contains(&channels) {
        return None;
    }
    let v: u16 = (2 << 11) | (idx << 7) | ((channels as u16) << 3);
    Some(v.to_be_bytes())
}

// =====================================================================================
// iOS だけ: ネイティブの口
// =====================================================================================
#[cfg(target_os = "ios")]
pub mod native {
    use super::*;
    use std::ffi::{c_char, CStr, CString};

    // ★ネイティブの口は、MAIo.m が読み込まれたとき（+load）に、関数の場所を ma_rs_io_register で渡してくる。Rust の束は dylib としても組まれ、
    //  そのときは Objective-C のファイルが無いので、直に結ぶとリンクで落ちる（アプリの実行ファイルは名前を外へ出さないので dlsym も使えない）。
    //  渡されていなければ「できない」として扱う（共有・選ぶは bad-request・AAC は使えない）
    type ShareFn = unsafe extern "C" fn(*const c_char, *const c_char, f64, f64, f64, f64);
    type PickFn = unsafe extern "C" fn(*const c_char, i32, *const c_char);
    type CopyFn = unsafe extern "C" fn(*const c_char, *const c_char, i64) -> i64;
    type AacOkFn = unsafe extern "C" fn(i32, i32) -> i32;
    type AacFn = unsafe extern "C" fn(*const c_char, *const c_char, i32, i32, i32, *mut i64) -> i64;
    struct Fns {
        share: ShareFn,
        pick: PickFn,
        copy: CopyFn,
        aac_ok: AacOkFn,
        aac: AacFn,
    }
    static FNS: OnceLock<Fns> = OnceLock::new();

    /// ★ネイティブ → Rust: 関数の場所を受け取る（MAIo.m の +load が 1 回だけ呼ぶ）
    #[no_mangle]
    pub extern "C" fn ma_rs_io_register(share: ShareFn, pick: PickFn, copy: CopyFn, aac_ok: AacOkFn, aac: AacFn) {
        let _ = FNS.set(Fns { share, pick, copy, aac_ok, aac });
    }

    unsafe fn ma_io_share(a: *const c_char, b: *const c_char, x: f64, y: f64, w: f64, h: f64) -> bool {
        match FNS.get() {
            Some(f) => {
                (f.share)(a, b, x, y, w, h);
                true
            }
            None => false,
        }
    }
    unsafe fn ma_io_pick(a: *const c_char, m: i32, b: *const c_char) -> bool {
        match FNS.get() {
            Some(f) => {
                (f.pick)(a, m, b);
                true
            }
            None => false,
        }
    }
    unsafe fn ma_io_scoped_copy(a: *const c_char, b: *const c_char, max: i64) -> i64 {
        FNS.get().map(|f| (f.copy)(a, b, max)).unwrap_or(-1)
    }
    unsafe fn ma_io_aac_ok(r: i32, c: i32) -> i32 {
        FNS.get().map(|f| (f.aac_ok)(r, c)).unwrap_or(0)
    }
    unsafe fn ma_io_aac_encode(p: *const c_char, o: *const c_char, r: i32, c: i32, b: i32, pr: *mut i64) -> i64 {
        FNS.get().map(|f| (f.aac)(p, o, r, c, b, pr)).unwrap_or(-1)
    }

    fn cs(s: &str) -> Option<CString> {
        CString::new(s).ok()
    }

    /// 共有シート（結果は ネイティブが window.__mbIoDone へ）
    pub fn share(path: &Path, req: &str, anchor: [f64; 4]) -> bool {
        let (Some(p), Some(r)) = (cs(&path.to_string_lossy()), cs(req)) else { return false };
        // SAFETY: どの文字列も NUL で終わる CString で、呼び出しの間だけ生きていればよい（ネイティブは主の列へ写してから使う）
        unsafe { ma_io_share(p.as_ptr(), r.as_ptr(), anchor[0], anchor[1], anchor[2], anchor[3]) }
    }

    /// 選ぶ（結果は ネイティブが写した物を ma_rs_io_take へ渡してから window.__mbIoDone へ）
    pub fn pick(kind: &str, multiple: bool, req: &str) -> bool {
        let (Some(k), Some(r)) = (cs(kind), cs(req)) else { return false };
        // SAFETY: 同上
        unsafe { ma_io_pick(k.as_ptr(), i32::from(multiple), r.as_ptr()) }
    }

    /// 「このアプリで開く」で来た file の URL を、許可の範囲で dst へ写す。大きさ（-1＝読めない・-2＝門番を超える）
    pub fn scoped_copy(url: &str, dst: &Path, max: u64) -> i64 {
        let (Some(u), Some(d)) = (cs(url), cs(&dst.to_string_lossy())) else { return -1 };
        // SAFETY: 同上（同期の呼び出し）
        unsafe { ma_io_scoped_copy(u.as_ptr(), d.as_ptr(), max as i64) }
    }

    pub fn aac_ok(sample_rate: u32, channels: u32) -> bool {
        // SAFETY: 値だけ
        unsafe { ma_io_aac_ok(sample_rate as i32, channels as i32) == 1 }
    }

    /// PCM（s16le）→ AAC の塊（4 バイトの長さ＋中身の並び）。(塊の数, 前置きのサンプルの数) か、負の値（失敗の種類）
    pub fn aac_encode(pcm: &Path, out: &Path, sample_rate: u32, channels: u32, bitrate: u32) -> Result<(i64, i64), i64> {
        let (Some(p), Some(o)) = (cs(&pcm.to_string_lossy()), cs(&out.to_string_lossy())) else { return Err(-2) };
        let mut priming: i64 = 0;
        // SAFETY: 同上・priming はこの関数の中の変数を指す
        let n = unsafe { ma_io_aac_encode(p.as_ptr(), o.as_ptr(), sample_rate as i32, channels as i32, bitrate as i32, &mut priming) };
        if n < 0 {
            Err(n)
        } else {
            Ok((n, priming))
        }
    }

    /// ★ネイティブ → Rust: 写した物の一覧（JSON）を一時の場所へ。戻りは InItem[] の JSON（ma_rs_io_free で放す）
    #[no_mangle]
    pub extern "C" fn ma_rs_io_take(json: *const c_char) -> *mut c_char {
        let out = if json.is_null() {
            "[]".to_string()
        } else {
            // SAFETY: ネイティブは NUL で終わる UTF-8 を渡す（呼び出しの間だけ生きている）
            let s = unsafe { CStr::from_ptr(json) }.to_string_lossy().into_owned();
            match io() {
                Some(io) => take_json(io, &s, false),
                None => "[]".to_string(),
            }
        };
        CString::new(out).unwrap_or_default().into_raw()
    }

    /// ★ネイティブ → Rust: 閉じているときの「このアプリで開く」で写した物を、受け取りの印つきで一時の場所へ。数・-1＝置き場がまだ
    #[no_mangle]
    pub extern "C" fn ma_rs_io_receive(json: *const c_char) -> i32 {
        let Some(io) = io() else { return -1 };
        if json.is_null() {
            return 0;
        }
        // SAFETY: ネイティブは NUL で終わる UTF-8 を渡す
        let s = unsafe { CStr::from_ptr(json) }.to_string_lossy().into_owned();
        let out = take_json(io, &s, true);
        serde_json::from_str::<Vec<InItem>>(&out).map(|v| v.len() as i32).unwrap_or(0)
    }

    #[no_mangle]
    pub extern "C" fn ma_rs_io_free(s: *mut c_char) {
        if !s.is_null() {
            // SAFETY: ma_rs_io_take が into_raw で渡したもの
            drop(unsafe { CString::from_raw(s) });
        }
    }

    static DEDUP: OpenedDedup = OpenedDedup::new();

    /// ★「このアプリで開く」・共有で受け取った（RunEvent::Opened）: file の URL を許可の範囲で写し、受け取りの印を付けて、画面へ知らせる。
    ///  元のファイルには書かない（LSSupportsOpeningDocumentsInPlace の「その場」で来ても、写してから読む）
    pub fn opened(app: &tauri::AppHandle, urls: &[tauri::Url]) {
        use tauri::Manager;
        // ★閉じているときに受け取りで起動すると、setup より先に来ることがある＝ここで一時の場所を決める
        let io = match io() {
            Some(io) => io.clone(),
            None => match super::super::commands::io_dirs_from_app(app) {
                Ok(io) => {
                    init(io.clone());
                    io
                }
                Err(_) => return,
            },
        };
        let urls: Vec<tauri::Url> = urls.iter().filter(|u| u.scheme() == "file" && DEDUP.first(u.as_str(), Instant::now())).cloned().collect();
        if urls.is_empty() {
            return;
        }
        let documents = app.path().document_dir().ok();
        let dirs = super::super::commands::dirs_from_app(app).ok();
        let app = app.clone();
        // ★大きいファイル（512MiB まで）を写すので、窓の土台のイベントの列（主のスレッド）から外す
        std::thread::spawn(move || {
            let io = &io;
            let mut n = 0;
            for u in &urls {
                let name = u.path_segments().and_then(|mut s| s.next_back()).map(percent_decode).unwrap_or_default();
                let file = u.to_file_path().ok();
                if receive_one(io, &name, file.as_deref(), documents.as_deref(), |tmp| scoped_copy(u.as_str(), tmp, iotmp::WORK_MAX)) {
                    n += 1;
                } else {
                    // 写せなかった: すぐもう一度来たら写し直す
                    DEDUP.forget(u.as_str());
                }
            }
            // 記録は数だけ（名前・パス・URL を書かない＝W-10）
            if let Some(d) = dirs.as_ref() {
                super::super::log_line(d, &format!("[V231] opened urls={} taken={n}", urls.len()));
            }
            if n > 0 {
                if let Some(w) = app.get_webview_window("main") {
                    let _ = w.eval("window.__mbIoInbox && window.__mbIoInbox()");
                }
            }
        });
    }

    fn percent_decode(s: &str) -> String {
        let b = s.as_bytes();
        let mut out = Vec::with_capacity(b.len());
        let mut i = 0;
        while i < b.len() {
            if b[i] == b'%' && i + 2 < b.len() {
                if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                    out.push(v);
                    i += 3;
                    continue;
                }
            }
            out.push(b[i]);
            i += 1;
        }
        String::from_utf8_lossy(&out).into_owned()
    }
}
