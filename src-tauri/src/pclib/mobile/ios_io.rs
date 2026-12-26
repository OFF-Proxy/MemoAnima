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
    /// ★V234 (A-168 の 1): ネイティブが写す途中で門番（512MiB）を超えて止めた物（path は空）
    #[serde(default, rename = "tooBig")]
    too_big: bool,
    /// ★V236 (A-179 の⑥): 写真を待つ上限（1 枚 60 秒）を越えて、ネイティブが飛ばした物（path は空）
    #[serde(default)]
    slow: bool,
}

/// ★ネイティブが写した物の一覧（`[{"path":…,"name":…}]`）を一時の場所へ写し、InItem[] の JSON を返す。写せなかったものは入れない
/// （門番を超えた・読めない）。壊れた JSON は空の一覧
pub fn take_json(io: &IoDirs, json: &str, recv: bool) -> String {
    let list: Vec<Picked> = serde_json::from_str(json).unwrap_or_default();
    let mut out: Vec<InItem> = Vec::new();
    for p in list {
        // ★V234 (A-168 の 1): 選ぶ道（recv でない）で大きすぎた物は、名札の無い印（tag が空・size 0）で返す＝画面が「{n}件は大きすぎる」を出す。
        //  受け取りの道（recv）は今までどおり入れない（数に入れると OS の写しを消してしまう＝V232 の決め）
        if p.too_big {
            if !recv {
                out.push(too_big_mark(&p.name));
            }
            continue;
        }
        // ★V236 (A-179 の⑥): 時間切れで飛ばした写真も、選ぶ道では名札の無い印で返す（大きさ SKIP_SLOW で見分ける）＝画面が
        //  「{n}枚は読み込めなかったので飛ばしました」を出す。受け取りの道には入れない（上と同じ理由）
        if p.slow {
            if !recv {
                out.push(slow_mark(&p.name));
            }
            continue;
        }
        match iotmp::in_put_file(io, &p.name, Path::new(&p.path), recv) {
            Ok(it) => out.push(it),
            Err(e) if e.0 == super::code::TOO_LARGE && !recv => out.push(too_big_mark(&p.name)),
            Err(_) => {}
        }
    }
    serde_json::to_string(&out).unwrap_or_else(|_| "[]".to_string())
}

/// ★V234 (A-168 の 1): 大きすぎて飛ばした印（名札が無い＝読む・捨てるの口には渡らない）
pub fn too_big_mark(name: &str) -> InItem {
    InItem { tag: String::new(), name: name.to_string(), size: SKIP_TOO_BIG }
}

/// ★V236 (A-179 の⑥): 名札の無い印の種類は大きさで見分ける（InItem の形＝約束の表は変えない）。0＝大きすぎた・1＝待っても読めなかった。
///  JS の側（src/mobileApp/library/ioSheets.ts の SKIP_SLOW）と同じ値
pub const SKIP_TOO_BIG: u64 = 0;
pub const SKIP_SLOW: u64 = 1;

/// ★V236 (A-179 の⑥): 待っても読めずに飛ばした印（名札が無い＝読む・捨てるの口には渡らない）
pub fn slow_mark(name: &str) -> InItem {
    InItem { tag: String::new(), name: name.to_string(), size: SKIP_SLOW }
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

/// ★V236 (A-178): 比べる前に、両方の本当の場所を取る。iOS の実機では `document_dir()` が `/var/…`、受け取りの URL が `/private/var/…` で来る
/// （`/var` は `/private/var` へのリンク）ので、字の上の比べ（is_os_inbox_copy）だけだと「Inbox の中」と分からず、鍵・控え・OS の写しを消す、が
/// どれも働かない。取るのは親のフォルダと Documents の本当の場所だけ（ファイルそのもののリンクは解かない＝リンクを辿って消さない）。
/// 親がリンクで外を指すと、本当の場所は Inbox の外になる＝Inbox の写しとして扱わない。取れなければ None（呼ぶ側は渡された字のまま）
pub fn real_places(file: &Path, documents: &Path) -> Option<(std::path::PathBuf, std::path::PathBuf)> {
    if file.components().any(|c| matches!(c, std::path::Component::ParentDir)) {
        return None;
    }
    let name = file.file_name()?;
    let parent = std::fs::canonicalize(file.parent()?).ok()?;
    let docs = std::fs::canonicalize(documents).ok()?;
    Some((parent.join(name), docs))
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
    receive_one_detail(io, name, file, documents, copy, &|| {}).0
}

/// ★V235: receive_one の中身。戻り: (写せたか, 写した元の姿＝写せたときだけ)。`before_delete` は試験だけが使う（消す直前に元を替える）
pub fn receive_one_detail(io: &IoDirs, name: &str, file: Option<&Path>, documents: Option<&Path>, copy: impl FnOnce(&Path) -> i64, before_delete: &dyn Fn()) -> (bool, Option<FileIdentity>) {
    let (tag, before) = receive_one_staged(io, name, file, documents, copy, before_delete);
    if let Some(t) = &tag {
        iotmp::in_publish(io, t);
    }
    (tag.is_some(), before)
}

/// ★V238: receive_one_detail の中身。一時の場所へ写して支度の印（画面にはまだ見せない）を付け、OS の写しを消すところまで。
/// 戻り: (写せたときの名札, 写した元の姿＝写せたときだけ)。呼ぶ側が、OS の写しの始末が決まってから見せる（iotmp::in_publish）か、
/// 決まらなければ取り消す（undo_receive）。先に見せると、取り消す前に画面が引き取って取り込める＝あとで同じ OS の写しをもう一度受け取って 2 回入る
fn receive_one_staged(io: &IoDirs, name: &str, file: Option<&Path>, documents: Option<&Path>, copy: impl FnOnce(&Path) -> i64, before_delete: &dyn Fn()) -> (Option<String>, Option<FileIdentity>) {
    // ★V235（独立レビューの止める 1）: 写す前の元の姿を控える。写している間に替わった（同じ名前の別の物を OS が置いた・書き足された）なら
    //  受け取らない。消す直前にももう一度見て、替わっていれば消さない（パスだけで消すと、同じ名前の別の物を消してしまう）
    let before = file.and_then(file_identity);
    let put = iotmp::in_put_prep(io, name, |tmp| match copy(tmp) {
        -2 => Err(super::Refusal(super::code::TOO_LARGE)),
        n if n < 0 => Err(super::Refusal(super::code::TARGET_MISSING)),
        _ => match file {
            Some(f) if before.is_some() && file_identity(f) != before => Err(super::Refusal(super::code::TARGET_MISSING)),
            _ => Ok(()),
        },
    })
    .ok();
    let ok = put.is_some();
    if ok {
        before_delete();
        if let (Some(f), Some(docs)) = (file, documents) {
            if before.is_some() && file_identity(f) == before && is_os_inbox_copy_on_disk(f, docs) {
                let _ = std::fs::remove_file(f);
            }
        }
    }
    (put.map(|it| it.tag), if ok { before } else { None })
}

/// ★V238: 写したのに OS の写しを消せず、控えにも書けなかった物は、受け取りを取り消す（一時の場所の写しを捨てる・まだ画面には見せていない）。
/// OS の写しは Inbox に残っている＝次の見回りがもう一度受け取る。取り消さないと、次の見回りが同じ物をもう 1 つ受け取る（2 回入る）。
/// 一時の場所の写しを消せなければ、受け取りを終わらせる印を置く（iotmp::in_cancel＝もう渡さない）
fn undo_receive(io: &IoDirs, tag: &str) {
    iotmp::in_cancel(io, tag);
}

/// ★V235（独立レビュー 2 回目の止める）: 受け取った物そのものがまだそこにある（＝OS の写しを消せなかった）か。同じ名前の別の物なら false
fn still_the_received(f: &Path, taken: &Option<FileIdentity>) -> bool {
    taken.is_some() && file_identity(f) == *taken
}

/// ★V235: ファイルの姿（リンクを辿らない）＝大きさ・変更の時刻・作った時刻・inode（unix）。同じ名前の別の物に替わったかを見る
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FileIdentity {
    len: u64,
    modified: Option<std::time::SystemTime>,
    created: Option<std::time::SystemTime>,
    ino: u64,
}
pub fn file_identity(p: &Path) -> Option<FileIdentity> {
    let m = std::fs::symlink_metadata(p).ok()?;
    if !m.file_type().is_file() {
        return None;
    }
    #[cfg(unix)]
    let ino = std::os::unix::fs::MetadataExt::ino(&m);
    #[cfg(not(unix))]
    let ino = 0;
    Some(FileIdentity { len: m.len(), modified: m.modified().ok(), created: m.created().ok(), ino })
}

// =====================================================================================
// ★V235 (A-178): 閉じているときの受け取り。OS が Documents/Inbox に置いたまま、アプリに知らせが来なかった写しを、
//  前に出たときに 1 件ずつ受け取りへ回す（呼ぶつなぎは次の Mac の作業）。決まりは今の受け取りのまま:
//  一時の場所へ写す → 受け取りの印 → 写せたときだけ、その 1 件の OS の写しを消す（receive_one・is_os_inbox_copy_on_disk・inbox_copy_rule）。
//  ・見るのは Inbox の直下の普通のファイルだけ（フォルダ・リンク・「.」で始まる物は見ない）。Inbox そのものがリンクなら何もしない
//  ・門番（512MiB）を超える物・読めない物は写さずに残し、控えに入れる（名前のハッシュ・大きさ・変更の時刻。大きさか時刻が変われば試し直す）
//  ・変更の時刻が新しすぎる物は次に回す（OS が写している途中かもしれない）。写している間に大きさか時刻が変わった物も次に回す
//  ・RunEvent::Opened の受け取り（receive_opened）と同じ 1 件を同時に扱わない（1 件ずつ同じ鍵を持ち、持ったあとでまだあるかを見る）
//  ・記録・控えに名前を書かない（W-10）
// =====================================================================================

/// ★V235: 変更の時刻がこれより新しい物は次に回す。OS が写している間は書くたびに変更の時刻が今になる。受け取りの写しは
///  OS が書き終えてからアプリを前に出す（見回りは前に出て 1.5 秒あと）ので、ふだんは当たらない。5 秒書かれていなければ書き終えたとみる
///  （写している間に変わったかは、写したあとにもう一度見る＝二重の網）
pub const INBOX_FRESH: Duration = Duration::from_secs(5);

/// ★V235: 控えのファイルの名前（置くのは設定の置き場＝`Dirs.config`・一時の場所の外。見回りと Opened の道が同じものを使う）
pub const INBOX_BOOK: &str = "inbox-skipped.json";

/// ★V235: Documents/Inbox の 1 件を扱う間に持つ鍵（見回りと RunEvent::Opened の受け取りが、同じ 1 件を同時に写さない）
static INBOX_LOCK: Mutex<()> = Mutex::new(());
fn inbox_guard() -> std::sync::MutexGuard<'static, ()> {
    match INBOX_LOCK.lock() {
        Ok(g) => g,
        Err(p) => p.into_inner(),
    }
}

/// ★V235: 「このアプリで開く」の 1 件（RunEvent::Opened の道）。OS の Inbox の写しなら見回りと同じ鍵を持ち、持ったあとでまだあるかを見てから
/// receive_one へ（見回りが先に受け取って消していれば、何もしない＝1 件が 2 回入らない）。Inbox の外の物は今までどおり
pub fn receive_opened(io: &IoDirs, name: &str, file: Option<&Path>, documents: Option<&Path>, book: Option<&Path>, copy: impl FnOnce(&Path) -> i64) -> bool {
    receive_opened_with(io, name, file, documents, book, copy, &|| {})
}

/// ★V235: receive_opened の中身（`before_delete` は試験だけが使う）
pub fn receive_opened_with(io: &IoDirs, name: &str, file: Option<&Path>, documents: Option<&Path>, book: Option<&Path>, copy: impl FnOnce(&Path) -> i64, before_delete: &dyn Fn()) -> bool {
    // ★V236 (A-178): 比べる前に両方の本当の場所を取る（`/var` と `/private/var`）。取れなければ渡された字のまま（前と同じ）
    let real = match (file, documents) {
        (Some(f), Some(d)) => real_places(f, d),
        _ => None,
    };
    let (file, documents) = match &real {
        Some((f, d)) => (Some(f.as_path()), Some(d.as_path())),
        None => (file, documents),
    };
    let in_inbox = matches!((file, documents), (Some(f), Some(d)) if is_os_inbox_copy(f, d));
    let _g = if in_inbox { Some(inbox_guard()) } else { None };
    if in_inbox && !file.map(|f| std::fs::symlink_metadata(f).map(|m| m.file_type().is_file()).unwrap_or(false)).unwrap_or(false) {
        return false;
    }
    // ★V237（ビルド 7 の前のレビューの直す）: 見回りが先に受け取ったのに OS の写しを消せなかった物（控えに「受け取った」で載っている同じ物）は、
    //  あとから来た Opened の道でも受け取らない（受け取ると 2 回入る）。見回りと同じ鍵の中で、見回りと同じ控えを読む
    if in_inbox {
        if let (Some(f), Some(d), Some(b)) = (file, documents, book) {
            if booked_as_received(b, f, d) {
                return false;
            }
        }
    }
    let (tag, taken) = receive_one_staged(io, name, file, documents, copy, before_delete);
    let ok = tag.is_some();
    // ★V235（独立レビューの止める 2）: 受け取ったのに OS の写しを消せなかった（まれ）: 見回りがもう一度受け取らないよう控える（見回りと同じ控え・同じ鍵の中）。
    //  ★独立レビュー 2 回目: 控えるのは受け取った物そのものがまだあるときだけ（同じ名前の別の物＝まだ受け取っていない物を控えない）・控えの値も受け取った物の姿から
    if ok && in_inbox {
        if let (Some(f), Some(b), Some(id)) = (file, book, taken.as_ref()) {
            // ★2 回目: 控えるのは Inbox の直下の物だけ（見回りが見るのも直下だけ＝下のフォルダの物を、直下の同じ名前の物と取り違えない）
            let direct = documents.map(|d| f.parent() == Some(d.join("Inbox").as_path())).unwrap_or(false);
            if direct && still_the_received(f, &taken) && !inbox_book_add(b, f, id) {
                // ★V238: 控えにも書けなかった: 受け取りを取り消す（OS の写しは残っている＝見回りがあとで 1 回だけ受け取る）
                if let Some(t) = &tag {
                    undo_receive(io, t);
                }
                return false;
            }
        }
    }
    // ★V238: OS の写しの始末（消えた・控えた・Inbox の外の物）が決まってから、画面に見せる
    if let Some(t) = &tag {
        iotmp::in_publish(io, t);
    }
    ok
}

/// ★V237: Inbox の直下の f が、控えに「受け取った」（前の版の控えを含む）で載っている同じ物（名前・大きさ・変更の時刻）か
fn booked_as_received(book: &Path, f: &Path, documents: &Path) -> bool {
    if f.parent() != Some(documents.join("Inbox").as_path()) {
        return false;
    }
    let (Some(n), Some(id)) = (f.file_name(), file_identity(f)) else { return false };
    let key = inbox_key(n);
    let mtime = mtime_stamp(id.modified.unwrap_or(std::time::UNIX_EPOCH));
    load_skips(book).iter().any(|e| e.why == SkipWhy::Received && e.key == key && e.size == id.len && e.mtime == mtime)
}

/// ★V235: 控えに 1 行（受け取ったのに OS の写しを消せなかった物）。値は受け取った物の姿から（試験からも呼ぶ）
/// ★V238: 戻り＝書けたか
pub fn inbox_book_add(book: &Path, f: &Path, id: &FileIdentity) -> bool {
    let Some(n) = f.file_name() else { return false };
    {
        let entry = InboxSkip { key: inbox_key(n), size: id.len, mtime: mtime_stamp(id.modified.unwrap_or(std::time::UNIX_EPOCH)), why: SkipWhy::Received, at: mtime_stamp(std::time::SystemTime::now()) };
        let mut skips = load_skips(book);
        skips.retain(|e| e.key != entry.key);
        skips.push(entry);
        save_skips(book, &skips)
    }
}

/// ★V235: 見回りの結果（記録は数だけ）
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq)]
pub struct InboxSweep {
    /// 受け取った（一時の場所に入り、受け取りの印が付いた）
    pub taken: u32,
    /// 写さずに残した（門番を超える・読めない＝控えに入れた、か控えにあった）
    pub kept: u32,
    /// 次に回した（新しすぎる・写している間に変わった・一時の場所に入れられなかった）
    pub later: u32,
    /// 写そうとした数（控えにあって試さなかった物は数えない）
    pub tried: u32,
}

/// ★V235: 控えの 1 行（名前は書かない）
#[derive(serde::Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
struct InboxSkip {
    /// 名前の SHA-256 の頭 16 バイト（16 進）
    key: String,
    size: u64,
    /// 変更の時刻（1970 からのナノ秒・字で持つ）
    mtime: String,
    /// ★V237 (A-178): なぜ控えたか。読めなかった物だけが時間で試し直す。前の版の控え（この欄が無い）は受け取った物と同じに扱う（試し直さない＝2 回入らない側）
    #[serde(default)]
    why: SkipWhy,
    /// ★V237: 控えた時刻（1970 からのナノ秒・字で持つ）。前の版の控えは空
    #[serde(default)]
    at: String,
}

/// ★V237 (A-178): 控えた理由
#[derive(serde::Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub enum SkipWhy {
    /// 受け取ったのに OS の写しを消せなかった（試し直すと 2 回入る＝大きさか時刻が変わるまで試さない）
    #[default]
    Received,
    /// 門番（512MiB）を超える（大きさは変わらない＝大きさか時刻が変わるまで試さない）
    Gate,
    /// 読めなかった（端末のロック中のデータ保護など一時的なことがある＝控えてから INBOX_RETRY たったら試し直す）
    Unreadable,
}

/// ★V237 (A-178): 読めなかった物を試し直すまでの時間。Inbox は利用者から見えないので、一時的に読めなかった物が
///  見えないまま残り続けないように。読めなければ、また同じ時間控える
pub const INBOX_RETRY: Duration = Duration::from_secs(24 * 60 * 60);

impl InboxSkip {
    /// 同じ物か（名前・大きさ・時刻。理由と控えた時刻は比べない）
    fn same(&self, o: &InboxSkip) -> bool {
        self.key == o.key && self.size == o.size && self.mtime == o.mtime
    }
    /// 今は試さないか（読めなかった物は、控えてから INBOX_RETRY たったら試す。控えた時刻が読めなければ試す）
    fn holds(&self, now: std::time::SystemTime) -> bool {
        match self.why {
            SkipWhy::Received | SkipWhy::Gate => true,
            SkipWhy::Unreadable => match self.at.parse::<u128>() {
                Ok(n) => {
                    let at = u64::try_from(n / 1_000_000_000).ok().map(|s| std::time::UNIX_EPOCH + Duration::from_secs(s));
                    match at.map(|at| now.duration_since(at)) {
                        Some(Ok(age)) => age < INBOX_RETRY,
                        // 控えた時刻が今より先（時計が戻った）: 試さないと、時計が追いつくまで残り続ける＝試す
                        _ => false,
                    }
                }
                Err(_) => false,
            },
        }
    }
}

/// 名前の控えの鍵（W-10＝名前そのものは書かない）
fn inbox_key(name: &std::ffi::OsStr) -> String {
    use sha2::{Digest, Sha256};
    let h = Sha256::digest(name.to_string_lossy().as_bytes());
    h[..16].iter().map(|b| format!("{b:02x}")).collect()
}
fn mtime_stamp(t: std::time::SystemTime) -> String {
    match t.duration_since(std::time::UNIX_EPOCH) {
        Ok(d) => d.as_nanos().to_string(),
        Err(e) => format!("-{}", e.duration().as_nanos()),
    }
}
fn load_skips(book: &Path) -> Vec<InboxSkip> {
    std::fs::read(book).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}
/// 控えを書く（書きかけを残さない: 横の一時の名前に書いてから名前を変える）。★V238: 戻り＝書けたか
/// （「受け取った」の控えが書けなかったときは、呼ぶ側が受け取りを取り消す。ほかの控えは、書けなくても次にもう一度試すだけ）
fn save_skips(book: &Path, v: &[InboxSkip]) -> bool {
    if let Some(dir) = book.parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let tmp = book.with_extension("tmp");
    if std::fs::write(&tmp, serde_json::to_vec(v).unwrap_or_default()).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return false;
    }
    if std::fs::rename(&tmp, book).is_err() {
        let _ = std::fs::remove_file(&tmp);
        return false;
    }
    true
}

/// ★V235: 見回りで差し替えられる所（試験だけが変える。製品は receive_os_inbox が既定を渡す）
pub struct InboxSweepHooks<'a> {
    /// 門番（製品は iotmp::WORK_MAX）
    pub max: u64,
    /// 読めるか（製品は開けるか）
    pub readable: &'a dyn Fn(&Path) -> bool,
    /// 写し終えて、まだ受け取りの印を付ける前（試験が「同時に」を作る）
    pub after_copy: &'a dyn Fn(),
    /// 受け取りの印を付けたあと、OS の写しを消す直前（試験が「同じ名前の別の物に替わる」を作る）
    pub before_delete: &'a dyn Fn(),
}

/// ★V235 (A-178): Documents/Inbox に残った OS の写しを 1 件ずつ受け取りへ回す。`book` は控えのファイル（一時の場所の外）。
/// 受け取れた数が 1 以上なら、呼ぶ側が画面へ知らせる（window.__mbIoInbox）
pub fn receive_os_inbox(io: &IoDirs, documents: &Path, book: &Path, now: std::time::SystemTime) -> InboxSweep {
    let readable = |p: &Path| std::fs::File::open(p).is_ok();
    receive_os_inbox_with(io, documents, book, now, &InboxSweepHooks { max: iotmp::WORK_MAX, readable: &readable, after_copy: &|| {}, before_delete: &|| {} })
}

pub fn receive_os_inbox_with(io: &IoDirs, documents: &Path, book: &Path, now: std::time::SystemTime, hooks: &InboxSweepHooks) -> InboxSweep {
    let mut s = InboxSweep::default();
    let inbox = documents.join("Inbox");
    // Inbox そのもの: リンクでないフォルダで、本当の場所が Documents の本当の場所の下の「Inbox」（inbox_copy_rule と同じ）
    match std::fs::symlink_metadata(&inbox) {
        Ok(m) if m.file_type().is_dir() => {}
        _ => return s,
    }
    match (std::fs::canonicalize(&inbox), std::fs::canonicalize(documents)) {
        (Ok(ci), Ok(cd)) if ci == cd.join("Inbox") => {}
        _ => return s,
    }
    let Ok(rd) = std::fs::read_dir(&inbox) else { return s };
    let mut names: Vec<std::ffi::OsString> = rd.flatten().map(|e| e.file_name()).collect();
    names.sort();
    let mut present: Vec<String> = Vec::new();
    for n in names {
        if n.to_string_lossy().starts_with('.') {
            continue;
        }
        let file = inbox.join(&n);
        let key = inbox_key(&n);
        present.push(key.clone());
        let _g = inbox_guard();
        // 鍵を持ってから見る（Opened の道が先に受け取って消したかもしれない）。普通のファイルだけ（フォルダ・リンクは触らない）
        let Ok(m) = std::fs::symlink_metadata(&file) else { continue };
        if !m.file_type().is_file() {
            continue;
        }
        let size = m.len();
        let mt = m.modified().unwrap_or(std::time::UNIX_EPOCH);
        // 書きかけを拾わない（時刻が今より先の物も、今から INBOX_FRESH の中なら次に回す）
        let fresh = match now.duration_since(mt) {
            Ok(age) => age < INBOX_FRESH,
            Err(e) => e.duration() < INBOX_FRESH,
        };
        if fresh {
            s.later += 1;
            continue;
        }
        let entry = InboxSkip { key: key.clone(), size, mtime: mtime_stamp(mt), why: SkipWhy::Received, at: mtime_stamp(now) };
        let mut skips = load_skips(book);
        // ★V237: 控えにある物は試さない。ただし読めなかった物は、控えてから INBOX_RETRY たったら試し直す
        if skips.iter().any(|e| e.same(&entry) && e.holds(now)) {
            s.kept += 1;
            continue;
        }
        let keep = |skips: &mut Vec<InboxSkip>, why: SkipWhy| {
            skips.retain(|e| e.key != entry.key);
            skips.push(InboxSkip { why, ..entry.clone() });
            save_skips(book, skips)
        };
        // 門番・読めない物は写さずに残す（OS の写しはそのまま・控えに入れる）
        if size > hooks.max {
            let _ = keep(&mut skips, SkipWhy::Gate);
            s.kept += 1;
            continue;
        }
        if !(hooks.readable)(&file) {
            let _ = keep(&mut skips, SkipWhy::Unreadable);
            s.kept += 1;
            continue;
        }
        s.tried += 1;
        let mut too_big = false;
        let name = n.to_string_lossy().into_owned();
        let (tag, taken) = receive_one_staged(io, &name, Some(&file), Some(documents), |tmp| match iotmp::copy_bounded(&file, tmp, hooks.max) {
            Ok(k) => {
                (hooks.after_copy)();
                // 写している間に変わった（書きかけ・書き足された）物は写さない＝次に回す
                match std::fs::symlink_metadata(&file) {
                    Ok(m2) if m2.file_type().is_file() && m2.len() == size && k == size && m2.modified().ok() == Some(mt) => k as i64,
                    _ => -1,
                }
            }
            Err(e) if e.0 == super::code::TOO_LARGE => {
                too_big = true;
                -2
            }
            Err(_) => -1,
        }, hooks.before_delete);
        if let Some(tag) = tag {
            // 受け取ったのに OS の写しが消せなかった（まれ）: 次の見回りで 2 回目を入れないよう控える（★受け取った物そのものがまだあるときだけ）
            if still_the_received(&file, &taken) && !keep(&mut skips, SkipWhy::Received) {
                // ★V238: 控えにも書けなかった: 受け取りを取り消して次に回す（OS の写しは残っている。取り消さないと、次の見回りがもう 1 つ受け取る）
                undo_receive(io, &tag);
                s.later += 1;
            } else {
                // OS の写しの始末（消えた・控えた）が決まってから、画面に見せる
                iotmp::in_publish(io, &tag);
                s.taken += 1;
            }
        } else if too_big {
            let _ = keep(&mut skips, SkipWhy::Gate);
            s.kept += 1;
        } else {
            s.later += 1;
        }
    }
    // 控えは、今 Inbox にある名前の分だけ残す（消えた物の行は捨てる）。★V235（独立レビューの直す）: 名前は鍵を持ってから**もう一度**数える
    //  （走りの頭の一覧だけだと、走りの途中で置かれ Opened の道が控えた物の行を捨ててしまう＝次の見回りがもう一度受け取る）
    let _g = inbox_guard();
    let now_present: Vec<String> = std::fs::read_dir(&inbox).map(|rd| rd.flatten().map(|e| inbox_key(&e.file_name())).collect()).unwrap_or_else(|_| present.clone());
    let skips = load_skips(book);
    let kept: Vec<InboxSkip> = skips.iter().filter(|e| now_present.contains(&e.key)).cloned().collect();
    if kept.len() != skips.len() {
        let _ = save_skips(book, &kept);
    }
    s
}

// =====================================================================================
// ★V236 (A-178): 前に出たときに見回りを 1 回走らせる口の決まり（ネイティブの口 ma_rs_io_sweep_inbox は下の native の中）。
//  ・引数は 3 つ（一時の場所・Documents・控え＝設定の置き場）。どれかがまだ決まっていなければ -1（次に前に出たときにもう一度）
//  ・同時に走るのは 1 つ（走っている間の 2 回目は 0 を返して何もしない）
//  ・画面へ知らせるのは受け取れた物があるときだけ。記録は数だけ（名前・パス・URL を書かない＝W-10）
// =====================================================================================

/// 口の戻り: 置き場がまだ
pub const SWEEP_NOT_READY: i32 = -1;
/// 口の戻り: もう走っている（何もしない）
pub const SWEEP_BUSY: i32 = 0;
/// 口の戻り: 走らせた（結果は別のスレッドで）
pub const SWEEP_STARTED: i32 = 1;

/// 見回りを始めてよいか（走っている印を立てる）。もう走っていれば false
pub fn sweep_begin(busy: &std::sync::atomic::AtomicBool) -> bool {
    !busy.swap(true, std::sync::atomic::Ordering::SeqCst)
}
pub fn sweep_end(busy: &std::sync::atomic::AtomicBool) {
    busy.store(false, std::sync::atomic::Ordering::SeqCst);
}

/// 見回りの記録の 1 行（数だけ）
pub fn sweep_log_line(s: &InboxSweep) -> String {
    format!("[V236] inbox sweep taken={} kept={} later={} tried={}", s.taken, s.kept, s.later, s.tried)
}

/// 画面へ知らせるか（受け取れた物があるときだけ）
pub fn sweep_notifies(s: &InboxSweep) -> bool {
    s.taken > 0
}

/// ★V237 (A-178): 見回りのあと `later`（新しすぎる・写す間に変わった）が残ったら、この時間のあとに 1 回だけもう一度見回る。
///  OS が写し終えるのを待つ（新しすぎるの目安 INBOX_FRESH の 5 秒＋1 秒）。2 回目のあとに残っても呼び直さない（次に前に出たとき）
pub const SWEEP_AGAIN_AFTER: Duration = Duration::from_secs(6);

/// ★V237: 見回りを走らせ、`later` が残ったら SWEEP_AGAIN_AFTER のあと 1 回だけもう一度。`run` は見回り 1 回・`wait` は待つ手（製品は
///  std::thread::sleep・試験は数える）・`report` は 1 回ごとの結果（記録と画面への知らせ）。
///  ★独立レビューの直す: 1 回目の結果は待つ前に渡す（1 回目で受け取れた物を、2 回目の 6 秒のあとまで知らせずに置かない）
pub fn sweep_twice(run: impl Fn() -> InboxSweep, wait: impl FnOnce(Duration), mut report: impl FnMut(InboxSweep)) {
    let first = run();
    let again = first.later > 0;
    report(first);
    if !again {
        return;
    }
    wait(SWEEP_AGAIN_AFTER);
    report(run());
}

/// ★口の中身（スレッドと窓を持たない形＝cargo test で回す）。`places` は (一時の場所, Documents, 控え)。決まっていなければ None。
///  `spawn` は主のスレッドの外で走らせる手（製品は std::thread::spawn）。`done` は見回り 1 回ごとの結果（記録と画面への知らせ・★V237: 2 回のこともある）
pub fn sweep_entry<P, D>(busy: &'static std::sync::atomic::AtomicBool, places: Option<(IoDirs, std::path::PathBuf, std::path::PathBuf)>, spawn: P, mut done: D) -> i32
where
    P: FnOnce(Box<dyn FnOnce() + Send + 'static>),
    D: FnMut(InboxSweep) + Send + 'static,
{
    let Some((io, documents, book)) = places else { return SWEEP_NOT_READY };
    if !sweep_begin(busy) {
        return SWEEP_BUSY;
    }
    spawn(Box::new(move || {
        // ★独立レビューの直す 1: 走りの途中で落ちても（パニック）、走っている印は必ず下ろす。下ろさないと、アプリを開き直すまで
        //  見回りが二度と走らない（OS の写しは Inbox に残るので失いはしないが、受け取れなくなる）
        let guard = SweepGuard(busy);
        // ★V237: later が残ったら 6 秒あとに 1 回だけもう一度（走っている印は立てたまま＝その間の 2 つ目は走らない）。結果は 1 回ごとに渡す
        sweep_twice(|| receive_os_inbox(&io, &documents, &book, std::time::SystemTime::now()), std::thread::sleep, |s| done(s));
        drop(guard);
    }));
    SWEEP_STARTED
}

/// 走っている印を、スコープを出るとき（落ちたときも）に下ろす見張り
pub struct SweepGuard(pub &'static std::sync::atomic::AtomicBool);
impl Drop for SweepGuard {
    fn drop(&mut self) {
        sweep_end(self.0);
    }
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

    /// ★V245w ネイティブ → Rust: メモリの警告を記録に 1 行（10 秒に 1 行まで）
    #[no_mangle]
    pub extern "C" fn ma_rs_io_memory_warning() {
        static LAST: std::sync::Mutex<Option<std::time::SystemTime>> = std::sync::Mutex::new(None);
        let Some(d) = APP.get().and_then(|app| super::super::commands::dirs_from_app(app).ok()) else { return };
        let now = std::time::SystemTime::now();
        let Ok(mut last) = LAST.lock() else { return };
        if super::super::applog::memory_warn_due(*last, now) {
            *last = Some(now);
            super::super::log_line(&d, "[mem] warning");
        }
    }

    #[no_mangle]
    pub extern "C" fn ma_rs_io_free(s: *mut c_char) {
        if !s.is_null() {
            // SAFETY: ma_rs_io_take が into_raw で渡したもの
            drop(unsafe { CString::from_raw(s) });
        }
    }

    static DEDUP: OpenedDedup = OpenedDedup::new();

    /// ★V236 (A-178): ネイティブの呼び戻しには AppHandle が無いので、起動のとき（setup・Opened）に 1 回だけ控える
    static APP: OnceLock<tauri::AppHandle> = OnceLock::new();
    pub fn remember_app(app: &tauri::AppHandle) {
        let _ = APP.set(app.clone());
    }
    static SWEEPING: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

    /// ★V236 (A-178) ネイティブ → Rust: 前に出たとき（MAIo.m の起動の保険のあと）に、Documents/Inbox の見回りを 1 回走らせる。
    ///  写すのは主のスレッドの外（512MiB まで）。鍵は receive_os_inbox が 1 件ずつ取る。受け取れた物があるときだけ画面へ知らせる。
    ///  戻り: 1＝走らせた・0＝もう走っている・-1＝置き場がまだ（次に前に出たときにもう一度）
    #[no_mangle]
    pub extern "C" fn ma_rs_io_sweep_inbox() -> i32 {
        use tauri::Manager;
        let Some(app) = APP.get() else { return SWEEP_NOT_READY };
        let dirs = super::super::commands::dirs_from_app(app).ok();
        let places = match (io(), app.path().document_dir().ok(), dirs.as_ref()) {
            (Some(io), Some(documents), Some(d)) => Some((io.clone(), documents, d.config.join(INBOX_BOOK))),
            _ => None,
        };
        let app = app.clone();
        sweep_entry(
            &SWEEPING,
            places,
            |f| {
                std::thread::spawn(f);
            },
            move |s| {
                if let Some(d) = dirs.as_ref() {
                    super::super::log_line(d, &sweep_log_line(&s));
                }
                if sweep_notifies(&s) {
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.eval("window.__mbIoInbox && window.__mbIoInbox()");
                    }
                }
            },
        )
    }

    /// ★「このアプリで開く」・共有で受け取った（RunEvent::Opened）: file の URL を許可の範囲で写し、受け取りの印を付けて、画面へ知らせる。
    ///  元のファイルには書かない（LSSupportsOpeningDocumentsInPlace の「その場」で来ても、写してから読む）
    pub fn opened(app: &tauri::AppHandle, urls: &[tauri::Url]) {
        use tauri::Manager;
        remember_app(app);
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
        // ★V235: 受け取ったのに OS の写しを消せなかった物の控え（見回りと同じファイル＝設定の置き場・一時の場所の外）
        let book = dirs.as_ref().map(|d| d.config.join(INBOX_BOOK));
        let app = app.clone();
        // ★大きいファイル（512MiB まで）を写すので、窓の土台のイベントの列（主のスレッド）から外す
        std::thread::spawn(move || {
            let io = &io;
            let mut n = 0;
            for u in &urls {
                let name = u.path_segments().and_then(|mut s| s.next_back()).map(percent_decode).unwrap_or_default();
                let file = u.to_file_path().ok();
                // ★V235 (A-178): OS の Inbox の写しは、前に出たときの見回り（receive_os_inbox）と同じ鍵を持ってから
                if receive_opened(io, &name, file.as_deref(), documents.as_deref(), book.as_deref(), |tmp| scoped_copy(u.as_str(), tmp, iotmp::WORK_MAX)) {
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
