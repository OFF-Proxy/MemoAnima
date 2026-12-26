//! メモアニマ (MemoAnima) — Tauri バックエンド
//!
//! 公開コマンド:
//! - `app_info`             : アプリ名・バージョン・マイルストン
//! - `read_file_bytes`      : ファイルをバイト列で読む（ビューア用）
//! - `scan_flipnote_folder` : うごメモ保存フォルダの read-only 再帰スキャン（直接一覧）
//! - `import_flipnotes`     : 取り込み元→PCライブラリへ独立コピー（M2・元は不変）
//! - `scan_library`         : PCライブラリの索引一覧（M2）
//! - `load_thumb`/`save_thumb` : サムネイルPNGのディスクキャッシュ（M2）
//! - `load_settings`/`save_settings` : アプリ設定の永続化（M2・ライブラリフォルダ等）
//! - `discord_presence_set` : Discord のプレイ状況を出す／消す（V193・デスクトップだけ・積むだけで待たない）

// V211 (M-1b): モバイルの登録の表（mobile_app.rs）は PC の命令の一部だけを出すので、残りは iOS では使われない（警告を出さない）
#![cfg_attr(mobile, allow(dead_code))]

pub mod library;
pub mod pclib;
#[cfg(feature = "sync-dev")] mod sync;
// V193 (A-95): Discord にプレイ状況を表示する。**デスクトップだけ**（モバイルには入れない）
#[cfg(desktop)]
mod discord;
// ★V244b (A-226): トーンとペンの種類の一覧を出す別ウィンドウ（デスクトップだけ）
#[cfg(desktop)]
mod kindwin;
// V211 (M-1b): モバイル（iOS）の入口と登録の表。デスクトップの run() と登録の表は下のまま
#[cfg(mobile)]
mod mobile_app;
#[cfg(mobile)]
pub use mobile_app::run;

use std::fs;
use std::path::Path;
use tauri::{Emitter, Manager};

#[tauri::command]
fn app_info() -> serde_json::Value {
    serde_json::json!({
        // M7-2c: 商標衝突回避のため 2026-07-27 に改名（旧称は非公開の開発記録を参照）
        "name": "メモアニマ (MemoAnima)",
        "version": env!("CARGO_PKG_VERSION"),
        // M7-1 R-C: タイトル下の表示（バージョン＋非公式表明）に使う
        "milestone": "非公式・非営利のファンツール",
        // V201 (M-1a・要件 §4-6): ビルドの対象の OS（windows・macos・ios・android）。PC はこの値を使わない
        //  （モバイルの入口が受け取って、判定を読む前に platform.ts の setPlatformOs へ渡す）
        "os": std::env::consts::OS,
    })
}

/// 任意のファイルをバイト列で読み込む（ビューアが .kwz/.ppm を flipnote.js に渡すのに使う）。
/// ⚠ V169: **.memoanima を読む道には使わない**（JSON 配列は 128MiB＝134,217,728 要素でレンダラが致命停止する）。
/// 呼び出し元一覧（**一覧が正**・増えたら赤・V170 で画像が抜けた）は `scripts/v169_smoke.ts` の検査1。.memoanima と画像は `read_file_raw` を通す。
#[tauri::command]
fn read_file_bytes(path: String) -> Result<Vec<u8>, String> {
    fs::read(&path).map_err(|e| format!("読み込み失敗: {e}"))
}

/// M10-7: 生バイナリのまま返す（IPC の raw response）。
/// `read_file_bytes` は `Vec<u8>` を JSON 配列にシリアライズするため、数百MBの動画では
/// 現実的な速度・メモリで扱えない。動画からの音声抽出はこちらを使う。
/// **`read_file_bytes` は他の呼び出し元があるので触らない。**
///
/// `max_bytes` を渡すと**読み込む前に** metadata でサイズを見て、超えていれば
/// `TOO_LARGE:<実サイズ>` を返す。読んでから捨てる形にすると、Rust 側の Vec と
/// IPC 転送で実測 1.1GB のファイルがアプリごと落ちた（0xE0000008 / 572MB は成功）。
#[tauri::command]
fn read_file_raw(path: String, max_bytes: Option<u64>) -> Result<tauri::ipc::Response, String> {
    if let Some(limit) = max_bytes {
        let len = fs::metadata(&path)
            .map_err(|e| format!("読み込み失敗: {e}"))?
            .len();
        if len > limit {
            return Err(format!("TOO_LARGE:{len}"));
        }
    }
    let bytes = fs::read(&path).map_err(|e| format!("読み込み失敗: {e}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// うごメモ3Dの保存フォルダを read-only で再帰スキャンし、生の .kwz/.ppm 一覧を返す。
#[tauri::command]
fn scan_flipnote_folder(root: String) -> Result<Vec<library::FlipnoteEntry>, String> {
    library::scan(&root)
}

/// 取り込み元からPCライブラリへ独立コピー（元は不変・内容ハッシュで重複回避）。
/// 進捗は `import-progress` イベントで通知（M3）。
#[tauri::command]
async fn import_flipnotes(
    app: tauri::AppHandle,
    src_root: String,
    lib_root: String,
) -> Result<pclib::ImportResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        pclib::import(&src_root, &lib_root, |p| {
            let _ = app.emit("import-progress", p);
        })
    })
    .await
    .map_err(|e| format!("取り込みタスク失敗: {e}"))?
}

/// 進行中の取り込みを中断する。
#[tauri::command]
fn cancel_import() {
    pclib::cancel_import();
}

/// 単発ファイル（.kwz/.ppm）の取り込み（合作受け取り）。
#[tauri::command]
fn import_single_file(
    lib_root: String,
    src_path: String,
    album: String,
) -> Result<(String, String), String> {
    pclib::import_single_file(&lib_root, &src_path, &album)
}

/// PCライブラリの一覧（索引ベース・実在ファイルのみ＋.animemoプロジェクト）。
#[tauri::command]
fn scan_library(lib_root: String) -> Result<Vec<pclib::LibraryView>, String> {
    pclib::scan_library(&lib_root)
}

/// M11-4: 外部変更の軽量検知用の指紋（フォーカス復帰のたびに呼び、変化時だけ本スキャン）。
#[tauri::command]
fn library_stamp(lib_root: String) -> Result<String, String> {
    pclib::library_stamp(&lib_root)
}

/// V154 (W-1): 保存の途中で終了した跡（本体が無く `<本体>.bak` だけがある作品）を集める。
/// **読むだけ**。復元するかどうかは利用者が決める（`recover_project`）。
#[tauri::command]
fn list_recoverable(lib_root: String) -> Result<Vec<pclib::RecoverableView>, String> {
    pclib::scan_recoverable(&lib_root)
}

/// V154 (W-1): 控え（`.bak`）から作品を戻す。本体が在るときは何もしない（上書きしない）。
#[tauri::command]
fn recover_project(lib_root: String, rel_path: String) -> Result<String, String> {
    pclib::recover_project(&lib_root, &rel_path)
}

/// V173 (A-65): クラウド経由で末尾に `.gz` が付いて見えなくなっている作品を探す（**読むだけ**）。
#[tauri::command]
fn scan_renamed_projects(lib_root: String) -> Result<Vec<String>, String> {
    pclib::scan_renamed_projects(&lib_root)
}

/// V173 (A-65): `.gz` を外して元の名前へ戻す（中身に触れない・同名があれば飛ばす）。
#[tauri::command]
fn fix_renamed_projects(lib_root: String) -> Result<pclib::FixRenamedResult, String> {
    pclib::fix_renamed_projects(&lib_root)
}

/// V173 (A-65): 利用者が選んだ 1 個が作品かを中身で見る（先頭 2B と末尾 16B だけ）。
#[tauri::command]
fn probe_project_file(path: String) -> Result<pclib::ProbeResult, String> {
    pclib::probe_project_file(&path)
}

/// アルバム一覧。
#[tauri::command]
fn list_albums(lib_root: String) -> Result<Vec<String>, String> {
    pclib::list_albums(&lib_root)
}

/// アルバム作成。
#[tauri::command]
fn create_album(lib_root: String, name: String) -> Result<String, String> {
    pclib::create_album(&lib_root, &name)
}

/// アルバムのリネーム。
#[tauri::command]
fn rename_album(lib_root: String, old: String, new: String) -> Result<String, String> {
    pclib::rename_album(&lib_root, &old, &new)
}

/// アルバム削除（M11-1: 作品0件のみ。アプリ/OS 由来の付属物は一緒に削除する）。
#[tauri::command]
fn delete_album(lib_root: String, name: String) -> Result<(), String> {
    pclib::delete_album(&lib_root, &name)
}

/// メモ/プロジェクトを1件削除（ライブラリ内のみ・SD/取り込み元は非接触）。
/// 対象パスはサーバ側で索引から解決する（フロントのパスは信用しない）。
#[tauri::command]
fn delete_note(
    lib_root: String,
    hash: String,
    album: String,
    name: String,
) -> Result<(), String> {
    pclib::delete_item(&lib_root, &hash, &album, &name)
}

/// メモを別アルバムへ移動。
#[tauri::command]
fn move_note(lib_root: String, hash: String, dest_album: String) -> Result<(), String> {
    pclib::move_note(&lib_root, &hash, &dest_album)
}

/// M11-3: プロジェクト（.memoanima/.animemo）を別アルバムへ移動（サイドカーPNGも一緒に）。
#[tauri::command]
fn move_project(
    lib_root: String,
    album: String,
    name: String,
    dest_album: String,
) -> Result<String, String> {
    pclib::move_project(&lib_root, &album, &name, &dest_album)
}

/// アルバム内のメモ表示順を保存。
#[tauri::command]
fn set_note_order(lib_root: String, hashes: Vec<String>) -> Result<(), String> {
    pclib::set_note_order(&lib_root, &hashes)
}

/// プロジェクト（.animemo）を保存（サイドカーサムネ付き）。
#[tauri::command]
fn save_project(
    lib_root: String,
    album: String,
    name: String,
    data: Vec<u8>,
    thumb_png: Vec<u8>,
) -> Result<String, String> {
    // V216b (A-126): 画面は呼ばない命令（C-24）。登録は外さず、**置き換えない側**を通す（その作品のファイル無し・置き換え無し）
    pclib::save_project_checked(&lib_root, &album, &name, &data, &thumb_png, pclib::SaveGuard::default())
}

/// サムネイルPNGをキャッシュから読む（無ければ null）。
#[tauri::command]
fn load_thumb(lib_root: String, hash: String) -> Result<Option<Vec<u8>>, String> {
    pclib::load_thumb(&lib_root, &hash)
}

/// サムネイルPNGをキャッシュへ保存する。
#[tauri::command]
fn save_thumb(lib_root: String, hash: String, png: Vec<u8>) -> Result<(), String> {
    pclib::save_thumb(&lib_root, &hash, &png)
}

/// M10-14: 直置きプロジェクトのサイドカーサムネを書き戻す（lib_root 封じ込め検証あり）。
#[tauri::command]
fn save_project_thumb(lib_root: String, project_path: String, png: Vec<u8>) -> Result<(), String> {
    pclib::save_project_thumb(&lib_root, &project_path, &png)
}

/// M10-16: ドロップ取り込み — 元ファイルを Rust 側で読んでライブラリへ直接保存する
/// （バイト列を IPC に通さない。src_path は読むだけ・書き込みは lib_root 配下のみ）。
#[tauri::command]
fn import_project_file(
    lib_root: String,
    album: String,
    name: String,
    src_path: String,
    thumb_png: Vec<u8>,
) -> Result<String, String> {
    pclib::import_project_file(&lib_root, &album, &name, &src_path, &thumb_png)
}

// ---- M6-1: エクスポート書き出し ----

/// 書き出し結果をユーザー選択パスへ保存する（保存ダイアログで得た絶対パス）。
/// 大容量出力に備えチャンク分割呼び出しに対応: first=true で新規作成（truncate）、
/// false で追記。フロントは数MB単位で順次呼び出す。
#[tauri::command]
fn export_write(path: String, data: Vec<u8>, first: bool) -> Result<(), String> {
    use std::io::Write;
    let mut opts = fs::OpenOptions::new();
    if first {
        opts.create(true).write(true).truncate(true);
    } else {
        opts.create(true).append(true);
    }
    let mut f = opts
        .open(&path)
        .map_err(|e| format!("書き出し先を開けません: {e}"))?;
    f.write_all(&data).map_err(|e| format!("書き出し失敗: {e}"))?;
    // ★V230 (A-150): `first: true` で作って書けた置き場だけを覚える（書き出しのあとの「保存先を開く」が開いてよい所）
    if first {
        exported::remember(&mut exported::list(), &path);
    }
    Ok(())
}

/// ★V230 (A-150): 書き出しのあとの「保存先を開く」が開いてよい置き場。アプリを起動してから `export_write` が `first: true` で作り、
/// 書けた置き場だけ（**メモリの中だけ**・設定に書かない・新しい方から 20 件まで）。それ以外は断る＝画面から好きな置き場を開けない
mod exported {
    use std::collections::VecDeque;
    use std::sync::{Mutex, MutexGuard, OnceLock};

    pub const MAX: usize = 20;

    pub fn list() -> MutexGuard<'static, VecDeque<String>> {
        static L: OnceLock<Mutex<VecDeque<String>>> = OnceLock::new();
        L.get_or_init(|| Mutex::new(VecDeque::new()))
            .lock()
            .unwrap_or_else(|e| e.into_inner())
    }

    /// 覚える（同じ置き場はいちばん新しくする・20 件を超えたら古い方から忘れる）
    pub fn remember(l: &mut VecDeque<String>, path: &str) {
        l.retain(|p| p != path);
        l.push_back(path.to_string());
        while l.len() > MAX {
            l.pop_front();
        }
    }

    /// 開いてよいか（書き出しで渡された字とそのまま同じ置き場だけ）
    pub fn allowed(l: &VecDeque<String>, path: &str) -> bool {
        l.iter().any(|p| p == path)
    }
}

// ---- F-3: オートセーブ（アプリ設定領域 autosave/。クラッシュ復元用） ----

/// 単一ファイル形式: `AMAS1\n<meta JSON 1行>\n<gzipプロジェクトバイト列>`
/// meta と data を1ファイルで原子的に置換する（2ファイル分割だと片方だけ新しくなる
/// クラッシュ窓があり、復元時に別ファイルへ上書きし得る — 独立レビューの指摘#1）。
const AUTOSAVE_MAGIC: &[u8] = b"AMAS1\n";

fn autosave_paths(
    app: &tauri::AppHandle,
) -> Result<(std::path::PathBuf, std::path::PathBuf), String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("設定フォルダ取得失敗: {e}"))?
        .join("autosave");
    let file = dir.join("current.asv");
    Ok((dir, file))
}

/// tmp書き→（既存があれば.bak退避→）rename の原子的置換（save_project と同じ作法）
fn atomic_replace(dir: &std::path::Path, dest: &std::path::Path, bytes: &[u8]) -> Result<(), String> {
    atomic_replace_with(dir, dest, bytes, |p, b| fs::write(p, b))
}

/// `atomic_replace` の本体。`write` は一時ファイルを書く 1 手（本物は `fs::write`）。
/// V201 (P-4): テストが「書いている途中で失敗する」を差し込めるように口を開けた
fn atomic_replace_with(
    dir: &std::path::Path,
    dest: &std::path::Path,
    bytes: &[u8],
    write: impl Fn(&std::path::Path, &[u8]) -> std::io::Result<()>,
) -> Result<(), String> {
    use std::sync::atomic::{AtomicU64, Ordering};
    static N: AtomicU64 = AtomicU64::new(0);
    let name = dest
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("autosave");
    let tmp = dir.join(format!("{name}.{}.tmp", N.fetch_add(1, Ordering::SeqCst)));
    if let Err(e) = write(&tmp, bytes) {
        // ★V201 (P-4): 書いている途中で失敗したら、書きかけの一時ファイルを消す（前は ? で抜けて残っていた）
        pclib::remove_tmp(&tmp);
        return Err(format!("書き込み失敗: {e}"));
    }
    // V154 (W-1・要件 §2-b ①): 確定の3手順は `pclib::commit_replace` に一本化した。
    // **オートセーブはこの経路**で、15秒ごとに走る＝危険な窓が開く回数は手動保存の比ではない。
    // 以前はここにも同じ3手順が別に書いてあり、`.bak` を消していた（＝窓で死ぬと戻せない）。
    pclib::commit_replace(dir, dest, &tmp)?;
    // V154 (W-6): オートセーブも**同じ扱い**。書いたものを読み戻して確かめ、違っていたら
    // 前の版（`current.asv.bak`）へ戻す。呼び出し側（editor）は Err を受けて「保存待ち」に
    // 戻すので、次の周期でもう一度作り直す
    pclib::verify_or_rollback(dir, dest, bytes)
}

/// オートセーブ保存の本体（AMAS1 組み立て＋原子的置換）。
/// 従来の save_autosave と M10-23 の save_autosave_raw が同じこの実装を使う。
fn save_autosave_impl(
    app: &tauri::AppHandle,
    data: &[u8],
    meta: &serde_json::Value,
) -> Result<String, String> {
    let (dir, file) = autosave_paths(app)?;
    fs::create_dir_all(&dir).map_err(|e| format!("オートセーブフォルダ作成失敗: {e}"))?;
    let meta_s = serde_json::to_string(meta).map_err(|e| format!("meta生成失敗: {e}"))?;
    let mut buf = Vec::with_capacity(AUTOSAVE_MAGIC.len() + meta_s.len() + 1 + data.len());
    buf.extend_from_slice(AUTOSAVE_MAGIC);
    buf.extend_from_slice(meta_s.as_bytes());
    buf.push(b'\n');
    buf.extend_from_slice(data);
    atomic_replace(&dir, &file, &buf)?;
    Ok(dir.to_string_lossy().to_string())
}

/// オートセーブを保存する。戻り値は保存先フォルダのパス（ユーザー告知用）。
#[tauri::command]
fn save_autosave(
    app: tauri::AppHandle,
    data: Vec<u8>,
    meta: serde_json::Value,
) -> Result<String, String> {
    save_autosave_impl(&app, &data, &meta)
}

// ---- M10-23: 保存系 IPC の raw ボディ版 ----
// number[] JSON（1バイト→数文字）を IPC に通すと 300ページ級で invoke だけで
// メインスレッドを約0.7秒塞ぐ実測だったため、raw ボディで受ける。
// 封筒: [u32 metaLen LE][meta JSON utf8]（[u32 partLen LE][part] × n）。
// 保存処理そのもの（AMAS1 組み立て・原子的置換・封じ込め・サニタイズ）は
// 既存実装（save_autosave_impl / pclib::save_project）へそのまま委譲する。

fn parse_save_envelope<'a>(
    body: &'a [u8],
    nparts: usize,
) -> Result<(serde_json::Value, Vec<&'a [u8]>), String> {
    const ERR: &str = "保存データの形式が不正です";
    let take_u32 = |o: usize| -> Result<usize, String> {
        body.get(o..o + 4)
            .map(|s| u32::from_le_bytes(s.try_into().unwrap()) as usize)
            .ok_or_else(|| ERR.to_string())
    };
    let mut o = 0usize;
    let ml = take_u32(o)?;
    o += 4;
    let meta_b = body.get(o..o + ml).ok_or_else(|| ERR.to_string())?;
    o += ml;
    let meta: serde_json::Value =
        serde_json::from_slice(meta_b).map_err(|e| format!("meta解析失敗: {e}"))?;
    let mut parts = Vec::with_capacity(nparts);
    for _ in 0..nparts {
        let l = take_u32(o)?;
        o += 4;
        parts.push(body.get(o..o + l).ok_or_else(|| ERR.to_string())?);
        o += l;
    }
    if o != body.len() {
        return Err(ERR.to_string());
    }
    Ok((meta, parts))
}

fn raw_body<'a>(request: &'a tauri::ipc::Request<'_>) -> Result<&'a [u8], String> {
    match request.body() {
        tauri::ipc::InvokeBody::Raw(b) => Ok(b.as_slice()),
        _ => Err("rawボディが必要です".to_string()),
    }
}

/// オートセーブ（raw ボディ版）: 封筒 = [meta JSON][data]
#[tauri::command]
fn save_autosave_raw(app: tauri::AppHandle, request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let body = raw_body(&request)?;
    let (meta, parts) = parse_save_envelope(body, 1)?;
    save_autosave_impl(&app, parts[0], &meta)
}

/// プロジェクト保存（raw ボディ版）: 封筒 = [meta JSON{libRoot,album,name,workFile?,replace?}][data][thumbPng]
/// ★V216b (A-126): `workFile`＝その作品のファイル（文字列か null）・`replace`＝［置き換える］を選んだ（真のときだけ）。
///  **欄が無いときは置き換えない側**（DEV の画像取り込みは在る名前で断られる）。比べるのは pclib（`save_project_checked`）
#[tauri::command]
fn save_project_raw(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let body = raw_body(&request)?;
    let (meta, parts) = parse_save_envelope(body, 2)?;
    let s = |k: &str| -> Result<String, String> {
        meta.get(k)
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .ok_or_else(|| format!("meta.{k} がありません"))
    };
    let work_file = meta.get("workFile").and_then(|v| v.as_str()).map(str::to_string);
    let guard = pclib::SaveGuard {
        work_file: work_file.as_deref(),
        allow_replace: meta.get("replace").and_then(|v| v.as_bool()) == Some(true),
    };
    pclib::save_project_checked(&s("libRoot")?, &s("album")?, &s("name")?, parts[0], parts[1], guard)
}

/// V216b (A-126): 保存先の名前の空き（"own"／"taken"／"reserved"／"free"）。読むだけ・パスは返さない
#[tauri::command]
fn save_target_status(
    lib_root: String,
    album: String,
    name: String,
    work_file: Option<String>,
) -> Result<pclib::NameStatus, String> {
    pclib::save_target_status(&lib_root, &album, &name, work_file.as_deref())
}

/// V216b (A-126): 空いている名前の案（`名前`／`名前 (2)`〜）。読むだけ
#[tauri::command]
fn free_project_name(lib_root: String, album: String, name: String) -> Result<String, String> {
    pclib::free_project_name(&lib_root, &album, &name)
}

/// V216b (A-126): その作品のファイルの大きさと更新時刻（オートセーブの印）。ライブラリの中の .memoanima だけ・読むだけ
#[tauri::command]
fn work_file_stamp(lib_root: String, path: String) -> Option<pclib::WorkFileStamp> {
    pclib::work_file_stamp(&lib_root, &path)
}

/// V200 (A-100): まとめ変換（アルバムの .kwz／.ppm → .memoanima）の 1 件を作る（raw ボディ版）。
/// 封筒は `save_project_raw` と同じ [meta JSON{libRoot,album,name}][data][thumbPng]。
/// 書くのは `pclib::create_project`（名前・一時ファイル・照合・サムネは保存と同じ。**同じ名前が在れば作らない**）
#[tauri::command]
fn create_project_raw(request: tauri::ipc::Request<'_>) -> Result<pclib::CreateProjectResult, String> {
    let body = raw_body(&request)?;
    let (meta, parts) = parse_save_envelope(body, 2)?;
    let s = |k: &str| -> Result<String, String> {
        meta.get(k)
            .and_then(|v| v.as_str())
            .map(str::to_string)
            .ok_or_else(|| format!("meta.{k} がありません"))
    };
    pclib::create_project(&s("libRoot")?, &s("album")?, &s("name")?, parts[0], parts[1])
}

/// V200 (A-100): その名前の `.memoanima` がもう在るか（まとめ変換の確認の件数）。読むだけ・パスは返さない
#[tauri::command]
fn projects_taken(lib_root: String, album: String, names: Vec<String>) -> Result<Vec<bool>, String> {
    pclib::projects_taken(&lib_root, &album, &names)
}

// V163: V161-B の「保存の gzip を Rust で行う」チャンク集積（gz_begin/gz_chunk/gz_abort/
// save_project_gz と flate2 依存）は撤去した。PV6 の保存は JS（Worker）が完成品
// （68.7MB 級）を組み、従来の save_project_raw（1回の raw ボディ）で届くため、
// 2.1GB の JSON を分割して流し込む仕掛けそのものが要らない。
// 書き込み側（pclib::save_project ＝ tmp→.bak→rename→照合）は従来と1手も変わらない。

/// AMAS1 を印（meta）と作品のバイト列に分ける（形が違えば None）
fn parse_autosave(bytes: &[u8]) -> Option<(serde_json::Value, &[u8])> {
    let rest = bytes.strip_prefix(AUTOSAVE_MAGIC)?;
    let nl = rest.iter().position(|&b| b == b'\n')?;
    let meta: serde_json::Value = serde_json::from_slice(&rest[..nl]).ok()?;
    Some((meta, &rest[nl + 1..]))
}

/// V201 (P-3): オートセーブを JS へ渡す封筒。`[u32 LE 頭の長さ][{meta, path} の JSON][作品のバイト列]`。
/// 頭は空白で埋めて、作品のバイト列が 8 の倍数の位置から始まるようにする（JS が写さずにビューのまま読めるように）。
/// JS の側は `saveCore.ts` の `readAutosaveEnvelope`（同じ形を v201_smoke [E-1] と下の単体テストが見る）
fn pack_autosave_payload(meta: &serde_json::Value, path: &std::path::Path, data: &[u8]) -> Vec<u8> {
    let mut head = serde_json::to_vec(&serde_json::json!({
        "meta": meta,
        "path": path.to_string_lossy(),
    }))
    .unwrap_or_default();
    while (4 + head.len()) % 8 != 0 {
        head.push(b' ');
    }
    let mut out = Vec::with_capacity(4 + head.len() + data.len());
    out.extend_from_slice(&(head.len() as u32).to_le_bytes());
    out.extend_from_slice(&head);
    out.extend_from_slice(data);
    out
}

/// オートセーブがあれば、封筒（`pack_autosave_payload`）を**生のバイト列**で返す（無ければ空の本体）。
/// V201 (P-3): 前は {meta, data, path} の data を JSON の数の配列で返していた（大きい作品のオートセーブは、
/// 起動のたびにレンダラが同じ所で落ちる＝V169 と同じ形）。`read_file_raw` と同じく `tauri::ipc::Response` で返す。
/// 置換途中クラッシュに備え `.bak` からの復旧も試みる（読む順・控えに回る条件は前と同じ）。
#[tauri::command]
fn load_autosave(app: tauri::AppHandle) -> Result<tauri::ipc::Response, String> {
    let (dir, file) = autosave_paths(&app)?;
    for p in [file.clone(), dir.join("current.asv.bak")] {
        if p.is_file() {
            if let Ok(bytes) = fs::read(&p) {
                if let Some((meta, data)) = parse_autosave(&bytes) {
                    return Ok(tauri::ipc::Response::new(pack_autosave_payload(&meta, &p, data)));
                }
            }
        }
    }
    Ok(tauri::ipc::Response::new(Vec::new()))
}

/// オートセーブを破棄する（.bak・一時ファイルも含む）。
#[tauri::command]
fn clear_autosave(app: tauri::AppHandle) -> Result<(), String> {
    let (dir, file) = autosave_paths(&app)?;
    if file.exists() {
        fs::remove_file(&file).map_err(|e| format!("破棄失敗: {e}"))?;
    }
    let _ = fs::remove_file(dir.join("current.asv.bak"));
    if let Ok(entries) = fs::read_dir(&dir) {
        for ent in entries.flatten() {
            let name = ent.file_name().to_string_lossy().to_string();
            if name.ends_with(".tmp") {
                let _ = fs::remove_file(ent.path());
            }
        }
    }
    Ok(())
}

/// アプリ設定（ライブラリフォルダ等）を読み込む。未作成なら空オブジェクト。
/// M7-1 R-A: 破損時はクラッシュせず `.broken` へ退避して既定値で起動
/// （`__recovered: true` を返してフロントが復旧案内を出す）。
#[tauri::command]
fn load_settings(app: tauri::AppHandle) -> Result<serde_json::Value, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("設定フォルダ取得失敗: {e}"))?;
    Ok(load_settings_impl(&dir))
}

/// HK1 (A-22): 読み込みの本体（隔離ディレクトリで検査できるよう分離）。
///
/// 復旧の3段構え:
///  1. `settings.json` が読めればそれ（ふつうの起動）
///  2. 壊れていれば `.broken` へ退避し、**`.bak`（1世代前・下の save が残す）を試す**。
///     読めれば**設定は失われていない**——静かに復旧してログに1行だけ残す
///     （オートセーブの `load_autosave` が `.bak` を試すのと同じ作法）
///  3. `.bak` も無い/壊れていれば既定値（`__recovered: true` でフロントが案内を出す＝従来どおり）
///
/// ★2 は書き込みの原子化（下の save_settings_impl）とセット。`.bak` 退避→確定 rename の
///  **すき間でクラッシュすると dest が一瞬存在しない**——そのとき従来は「初回起動」と誤認して
///  全設定が既定に戻っていた。dest が無くても `.bak` を見ることで、その窓も塞がる。
pub fn load_settings_impl(dir: &std::path::Path) -> serde_json::Value {
    let p = dir.join("settings.json");
    let bak = dir.join("settings.json.bak");
    let try_read = |path: &std::path::Path| -> Option<serde_json::Value> {
        let s = fs::read_to_string(path).ok()?;
        serde_json::from_str::<serde_json::Value>(&s).ok()
    };
    if !p.is_file() {
        // 初回起動 or 置換のすき間でクラッシュした直後。`.bak` があればそれが直近の設定
        if let Some(v) = try_read(&bak) {
            let _ = append_log_line(&dir.join("logs"), "[HK1] settings restored from .bak (dest missing)");
            return v;
        }
        return serde_json::json!({});
    }
    if let Some(v) = try_read(&p) {
        return v;
    }
    // 壊れている: 原因調査用に退避してから `.bak` を試す
    let broken = dir.join("settings.json.broken");
    let _ = fs::remove_file(&broken);
    let _ = fs::rename(&p, &broken);
    if let Some(v) = try_read(&bak) {
        let _ = append_log_line(&dir.join("logs"), "[HK1] settings restored from .bak (dest corrupted)");
        return v;
    }
    serde_json::json!({ "__recovered": true })
}

/// M7-1 R-A: ライブラリ索引のヘルスチェック（壊れていれば退避＋ディスク再構築して true）
#[tauri::command]
fn library_health(lib_root: String) -> Result<bool, String> {
    pclib::heal_index(&lib_root)
}

/// M7-1 R-A: フォルダ存在チェック（ライブラリフォルダ消失＝USB抜き等の起動時判定用）
#[tauri::command]
fn dir_exists(path: String) -> bool {
    std::path::Path::new(&path).is_dir()
}

/// M7-1 R-A: ローカルエラーログ追記（`app_config_dir/logs/animemo.log`）。
/// 1MB 超で `.1` へローテート（最大2世代）。**送信機能はない**（オフライン完結・ローカルのみ）。
/// V154b (W-10): ログの置き場（`app_config_dir/logs`）。**新しいフォルダは作らない**——
/// `settings.json` と `autosave/` が既にある場所の隣に置くので、
/// 既に入れている人にも更新するだけで効く（移行の作業がいらない）。
fn log_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("設定フォルダ取得失敗: {e}"))?
        .join("logs");
    fs::create_dir_all(&dir).map_err(|e| format!("ログフォルダ作成失敗: {e}"))?;
    Ok(dir)
}

/// V154b (W-10): **利用者を特定できるものを書かない**ための伏せ字。
///
/// ログは「送ってください」と頼む前提のものなので、**Windows のユーザー名**が入ると
/// それだけで個人が分かってしまう。ホームフォルダのパスを `<user>` に置き換える。
/// 大文字小文字と `\` / `/` の違いも拾う（Windows はどちらも通る）。
///
/// 作品名・アルバム名は**そもそも呼び出し側が渡さない**（W-10 の線引き）。
/// ここは、例外メッセージのように**こちらが文面を決められないもの**への保険。
fn redact_user(app: &tauri::AppHandle, text: &str) -> String {
    let Ok(home) = app.path().home_dir() else {
        return text.to_string();
    };
    redact_home(text, &home.to_string_lossy())
}

/// V154b (W-10): `redact_user` の中身（**引数だけで決まる**ので検査できる）。
/// `home` が空や短すぎるときは何もしない（`C:\` を伏せても意味が無く、誤爆だけが増える）。
pub fn redact_home(text: &str, home: &str) -> String {
    let home = home.to_string();
    if home.len() < 4 {
        return text.to_string();
    }
    let mut out = text.to_string();
    for needle in [home.clone(), home.replace('\\', "/")] {
        let lower_needle = needle.to_lowercase();
        loop {
            let Some(at) = out.to_lowercase().find(&lower_needle) else { break };
            let end = at + needle.len();
            // 小文字化でバイト長が変わる文字が混ざっていると位置がずれ得る。
            // ずれていたら**触らずに諦める**（伏せ字が甘くなるより、落ちるほうが困る）
            if end > out.len() || !out.is_char_boundary(at) || !out.is_char_boundary(end) {
                break;
            }
            out.replace_range(at..end, "<user>");
        }
    }
    out
}

/// V154b (W-10): ログのフォルダをエクスプローラーで開く（⚙ の「ログのフォルダを開く」）。
/// **パスをフロントに渡さない**（渡すと画面やクリップボード経由で利用者名が漏れる）。
#[tauri::command]
fn open_log_folder(app: tauri::AppHandle) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    let dir = log_dir(&app)?;
    app.opener()
        .open_path(dir.to_string_lossy().to_string(), None::<&str>)
        .map_err(|e| format!("フォルダを開けません: {e}"))
}

/// ★V230 (A-150): 書き出したファイル（動画・画像）を OS のファイラー（エクスプローラー・Finder）で**選んだ状態で**開く。
/// 開いてよいのは、この起動のあいだに `export_write` が `first: true` で作って書けた置き場だけ（`exported`）。それ以外・無いファイルは断る。
/// **断りの文にパスを入れない**（W-10。画面はログに 1 行だけ書く）。async＝メインスレッドで待たない。通信はしない（OS にパスを渡すだけ）
#[tauri::command]
async fn reveal_exported_file(app: tauri::AppHandle, path: String) -> Result<(), String> {
    use tauri_plugin_opener::OpenerExt;
    if !exported::allowed(&exported::list(), &path) {
        return Err("not exported".to_string());
    }
    if !std::path::Path::new(&path).is_file() {
        return Err("not found".to_string());
    }
    app.opener()
        .reveal_item_in_dir(std::path::PathBuf::from(&path))
        .map_err(|e| format!("reveal failed ({})", opener_error_kind(&e)))
}

/// V198: plugin-opener の断りを**パスの入らない**短い名前にする（ログに 1 行で書けるように）
fn opener_error_kind(e: &tauri_plugin_opener::Error) -> String {
    use tauri_plugin_opener::Error as E;
    match e {
        E::Io(io) => format!("io {:?}", io.kind()),
        E::NoParent(_) => "no parent".into(),
        E::UnsupportedPlatform => "unsupported".into(),
        #[cfg(windows)]
        E::Win32Error(w) => format!("win32 {:#010x}", w.code().0),
        #[cfg(windows)]
        E::FailedToConvertPathToItemIdList(_) => "item id list".into(),
        _ => "other".into(),
    }
}

/// V193 (A-95): Discord のプレイ状況を出す／消す（起動時・⚙・言語の切り替えでフロントから）。
/// **積むだけで待たない**（接続は discord.rs の専用スレッドが持つ・失敗はそこで握りつぶす）。
/// 渡せるのは「オンか」と「固定の 1 文（UI の言語）」だけ＝作品名・パスが入る口は無い
#[tauri::command]
fn discord_presence_set(enabled: bool, details: String) {
    #[cfg(desktop)]
    discord::set(enabled, details);
    #[cfg(not(desktop))]
    let _ = (enabled, details);
}

/// V175 (REQ §10-2): Mac で更新が済んだあとに開き直す（フロントは Mac のときだけ呼ぶ）。
/// updater は Mac では .app を置き換えるだけで、閉じも開き直しもしない（Windows はインストーラが閉じる）。
/// 新しいプラグインは足さず、本体の `AppHandle::restart` を呼ぶだけ。
/// **async にしてある**のは、restart をメインスレッドの外から呼ぶため——そうすると本体は終了の知らせ
///（`RunEvent::Exit`）を通してから開き直す＝下の `run` の Discord の後始末も通る（メインスレッドからだと飛ばされる）
#[tauri::command]
async fn restart_after_update(app: tauri::AppHandle) {
    app.restart();
}

#[tauri::command]
fn append_log(app: tauri::AppHandle, text: String) -> Result<(), String> {
    let dir = log_dir(&app)?;
    append_log_line(&dir, &redact_user(&app, &text))
}

/// V154b (W-10): 1行足す（**上限つき**）。`app` を要らない形にしてあるので検査できる。
///
/// 1MB を超えたら `memoanima.log.1` へ回して新しく書き始める＝**2世代まで**。
/// 無限に育てない（送ってもらうものなので、大きすぎると送れない）。
pub fn append_log_line(dir: &Path, text: &str) -> Result<(), String> {
    use std::io::Write;
    let p = dir.join("memoanima.log");
    if let Ok(md) = fs::metadata(&p) {
        if md.len() > 1_000_000 {
            let p1 = dir.join("memoanima.log.1");
            let _ = fs::remove_file(&p1);
            let _ = fs::rename(&p, &p1);
        }
    }
    let mut f = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&p)
        .map_err(|e| format!("ログを開けません: {e}"))?;
    writeln!(f, "{text}").map_err(|e| format!("ログ書き込み失敗: {e}"))
}

/// アプリ設定を保存する。
/// V151 (A-22): tmp→rename の原子的書込へ（プロジェクト保存 pclib と同じ作法）。
/// 従来の fs::write 直書きは、書込中のクラッシュ/電源断で settings.json が途中までの
/// 壊れた JSON になり、次回起動の load_settings が .broken へ退避して**全設定を失う**。
/// tmp に書き切ってから rename すれば、いつクラッシュしても settings.json は
/// 「旧の完全な内容」か「新の完全な内容」のどちらかにしかならない
/// （Windows の fs::rename は既存ファイルへの置換 = MOVEFILE_REPLACE_EXISTING）。
#[tauri::command]
fn save_settings(app: tauri::AppHandle, settings: serde_json::Value) -> Result<(), String> {
    let dir = app
        .path()
        .app_config_dir()
        .map_err(|e| format!("設定フォルダ取得失敗: {e}"))?;
    save_settings_impl(&dir, &settings)
}

/// HK1 (A-22): 書き込みの本体。従来の tmp→rename から、オートセーブと**同じ**
/// `atomic_replace`（V154 の形＝tmp 書き→`.bak` 温存→rename→読み戻し照合）へ揃えた。
/// 得るもの: ①1世代前が `.bak` に残る（上の load が復旧に使う）
/// ②書けたものが渡したものと一致することを毎回確かめる（違えば `.bak` へ自動復旧＝W-6/W-1 と同じ保証）
pub fn save_settings_impl(dir: &std::path::Path, settings: &serde_json::Value) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| format!("設定フォルダ作成失敗: {e}"))?;
    let s = serde_json::to_string_pretty(settings).map_err(|e| format!("設定生成失敗: {e}"))?;
    let dest = dir.join("settings.json");
    atomic_replace(dir, &dest, s.as_bytes())
}

/// M7-2c N-2: 旧identifier（com.root.animemo）の設定を新ディレクトリへ**コピー**する起動時移行。
/// - 新側に settings.json が既にあれば何もしない（初回の一度だけ実行される）
/// - コピーのみ。**旧フォルダは削除しない**（切り戻し可能に保つ）
/// - 対象: settings.json / autosave/ / logs/（直下ファイルのみ）
fn migrate_old_config_dir(new_dir: &Path) {
    if new_dir.join("settings.json").exists() {
        return;
    }
    let Some(parent) = new_dir.parent() else {
        return;
    };
    let old_dir = parent.join("com.root.animemo");
    if !old_dir.join("settings.json").exists() && !old_dir.join("autosave").is_dir() {
        return;
    }
    let _ = fs::create_dir_all(new_dir);
    let _ = fs::copy(old_dir.join("settings.json"), new_dir.join("settings.json"));
    for sub in ["autosave", "logs"] {
        let od = old_dir.join(sub);
        if !od.is_dir() {
            continue;
        }
        let nd = new_dir.join(sub);
        let _ = fs::create_dir_all(&nd);
        if let Ok(entries) = fs::read_dir(&od) {
            for e in entries.flatten() {
                if e.path().is_file() {
                    let _ = fs::copy(e.path(), nd.join(e.file_name()));
                }
            }
        }
    }
}

/// ★V230 (A-148): 作品のファイルから開く（ダブルクリック・「プログラムから開く」・Finder）。
/// 受けたパスはここで覚え、画面の準備ができたら画面が `take_opened_files` で受け取る（受け取ったら空にする）。
/// 開いている間に届いたものは `opened-files` の知らせを出す（中身は渡さない＝画面が受け取りに来る）。
/// **記録は数と捨てた理由の種類だけ**（名前とパスは書かない・W-10）
mod opened {
    use std::path::Path;
    use std::sync::{Mutex, MutexGuard, OnceLock};

    /// 引数を見た結果（受けたパス・捨てた数と理由）
    #[derive(Debug, Default, PartialEq)]
    pub struct Accepted {
        pub paths: Vec<String>,
        /// `-` で始まるもの
        pub flag: usize,
        /// 無いパス
        pub missing: usize,
        /// フォルダ
        pub folder: usize,
        /// 更新のあとの開き直しで来た（起動のときの引数と同じ）
        pub update: usize,
    }

    /// 引数（実行ファイルの名前は除いたもの）のうち、在るファイルだけを受ける。相対パスは `cwd` で解く
    pub fn accept_args<S: AsRef<std::ffi::OsStr>>(args: &[S], cwd: &Path) -> Accepted {
        let mut a = Accepted::default();
        for raw in args {
            let raw = raw.as_ref();
            let s = raw.to_string_lossy();
            if s.is_empty() || s.starts_with('-') {
                a.flag += 1;
                continue;
            }
            let p = Path::new(raw);
            let p = if p.is_absolute() { p.to_path_buf() } else { cwd.join(p) };
            if p.is_dir() {
                a.folder += 1;
            } else if p.is_file() {
                let v = p.to_string_lossy().to_string();
                if !a.paths.contains(&v) {
                    a.paths.push(v);
                }
            } else {
                a.missing += 1;
            }
        }
        a
    }

    /// Mac の Finder から（`RunEvent::Opened` の file:// の URL）。ファイルでないもの・無いものは捨てる
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    pub fn accept_paths(paths: Vec<std::path::PathBuf>) -> Accepted {
        let mut a = Accepted::default();
        for p in paths {
            if p.is_dir() {
                a.folder += 1;
            } else if p.is_file() {
                let v = p.to_string_lossy().to_string();
                if !a.paths.contains(&v) {
                    a.paths.push(v);
                }
            } else {
                a.missing += 1;
            }
        }
        a
    }

    /// 記録の 1 行（数と種類だけ）
    pub fn log_line(source: &str, a: &Accepted) -> String {
        format!(
            "[open] source={source} accepted={} dropped flag={} missing={} folder={} update={}",
            a.paths.len(),
            a.flag,
            a.missing,
            a.folder,
            a.update
        )
    }

    fn pending() -> MutexGuard<'static, Vec<String>> {
        static P: OnceLock<Mutex<Vec<String>>> = OnceLock::new();
        P.get_or_init(|| Mutex::new(Vec::new())).lock().unwrap_or_else(|e| e.into_inner())
    }
    /// 起動のときに受けたもの（更新のあとの開き直しの印に使う）
    pub fn startup() -> MutexGuard<'static, Vec<String>> {
        static P: OnceLock<Mutex<Vec<String>>> = OnceLock::new();
        P.get_or_init(|| Mutex::new(Vec::new())).lock().unwrap_or_else(|e| e.into_inner())
    }
    pub fn push(paths: &[String]) {
        let mut p = pending();
        for v in paths {
            if !p.contains(v) {
                p.push(v.clone());
            }
        }
    }
    pub fn take() -> Vec<String> {
        std::mem::take(&mut *pending())
    }

    /// 更新のあとの開き直しの印に書く値（受けたパスの並びの SHA-256。パスそのものは書かない）
    pub fn marker_of(paths: &[String]) -> String {
        use sha2::{Digest, Sha256};
        let mut h = Sha256::new();
        for p in paths {
            h.update(p.to_lowercase().as_bytes());
            h.update([0u8]);
        }
        hex::encode(h.finalize())
    }
    /// 印の中身: `<秒>\n<SHA-256>`。印は 30 分だけ効く（インストーラーが開き直すまで）
    pub const MARKER_TTL_SECS: u64 = 30 * 60;
    pub fn marker_text(now: u64, paths: &[String]) -> String {
        format!("{now}\n{}", marker_of(paths))
    }
    /// 印と同じ並び・期限の内なら true（＝更新のあとの開き直しで来た）
    pub fn marker_matches(text: &str, now: u64, paths: &[String]) -> bool {
        let mut it = text.lines();
        let (Some(t), Some(h)) = (it.next(), it.next()) else { return false };
        let Ok(t) = t.trim().parse::<u64>() else { return false };
        now >= t && now - t <= MARKER_TTL_SECS && !paths.is_empty() && h.trim() == marker_of(paths)
    }
}

/// ★V230 (A-148): 更新のあとの開き直しの印の置き場（設定の場所・名前は固定）
fn update_marker_path(app: &tauri::AppHandle) -> Option<std::path::PathBuf> {
    app.path().app_config_dir().ok().map(|d| d.join("update-relaunch.txt"))
}
fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// ★V230 (A-148): 受けたファイルを覚えて、画面へ知らせる（記録は数と種類だけ）
fn deliver_opened(app: &tauri::AppHandle, source: &str, a: &opened::Accepted, notify: bool) {
    if let Ok(dir) = log_dir(app) {
        let _ = append_log_line(&dir, &opened::log_line(source, a));
    }
    if a.paths.is_empty() {
        return;
    }
    opened::push(&a.paths);
    if notify {
        let _ = app.emit("opened-files", ());
    }
}

/// ★V230 (A-148): 受けたファイルがライブラリの中の作品（ライブラリの直下の、リンクでないアルバムのフォルダの中の .memoanima／.animemo・
/// 本体もリンクでない）なら、そのアルバムと名前。そうでなければ None（＝ドロップと同じ箱）。読むだけ
#[tauri::command]
fn opened_library_work(lib_root: String, path: String) -> Option<(String, String)> {
    let p = std::path::Path::new(&path);
    let name = p.file_name()?.to_str()?.to_string();
    let lower = name.to_ascii_lowercase();
    if !(lower.ends_with(".memoanima") || lower.ends_with(".animemo")) {
        return None;
    }
    let dir = p.parent()?;
    let album = dir.file_name()?.to_str()?.to_string();
    let link = |q: &std::path::Path| fs::symlink_metadata(q).map(|m| m.file_type().is_symlink()).unwrap_or(true);
    if lib_root.is_empty() || link(dir) || link(p) || !p.is_file() {
        return None;
    }
    let lib_c = std::path::Path::new(&lib_root).canonicalize().ok()?;
    if dir.parent()?.canonicalize().ok()? != lib_c {
        return None;
    }
    if album.starts_with('.') {
        return None; // サムネの置き場など（アルバムではない）
    }
    Some((album, name))
}

/// ★V230 (A-148): 画面が受け取る（受け取ったら空にする）。画面は起動の手続きのあとと、`opened-files` の知らせのときに呼ぶ
#[tauri::command]
fn take_opened_files() -> Vec<String> {
    opened::take()
}

/// ★V230 (A-148): Windows の更新の前に画面が呼ぶ。インストーラーは起動のときの引数のままアプリを開き直すので、
/// 起動のときに受けたファイルがあれば印を書く（次の起動で同じ並びが来たら開かない）。無ければ前の印を消す
#[tauri::command]
fn prepare_update_relaunch(app: tauri::AppHandle) {
    let Some(p) = update_marker_path(&app) else { return };
    let st = opened::startup().clone();
    if st.is_empty() {
        let _ = fs::remove_file(&p);
    } else {
        let _ = fs::write(&p, opened::marker_text(now_secs(), &st));
    }
}

/// ★V230 (A-148): 更新に失敗したら印を消す（次の普通の起動で開けなくならないように）
#[tauri::command]
fn cancel_update_relaunch(app: tauri::AppHandle) {
    if let Some(p) = update_marker_path(&app) {
        let _ = fs::remove_file(&p);
    }
}

/// ★V230 (A-148): 起動のときの引数を受ける（更新のあとの開き直しなら捨てる）。知らせは出さない（画面が起動の手続きのあとで受け取りに来る）
fn accept_startup_args(app: &tauri::AppHandle) {
    let args: Vec<std::ffi::OsString> = std::env::args_os().skip(1).collect();
    let cwd = std::env::current_dir().unwrap_or_default();
    let mut a = opened::accept_args(&args, &cwd);
    // ★V230 (独立レビューの指摘 3): 印に使うのは、開き直しで捨てる前の並び（このプロセスでもう一度更新したときも、同じファイルを開き直さない）
    *opened::startup() = a.paths.clone();
    if let Some(p) = update_marker_path(app) {
        if let Ok(text) = fs::read_to_string(&p) {
            let _ = fs::remove_file(&p);
            if opened::marker_matches(&text, now_secs(), &a.paths) {
                a.update = a.paths.len();
                a.paths.clear();
            }
        }
    }
    if !args.is_empty() {
        deliver_opened(app, "start", &a, false);
    }
}

#[cfg(desktop)]
pub fn run() {
    // V193 (A-95): 起動時刻を覚えるだけ（Discord の「経過時間」の起点。通信はしない）
    #[cfg(desktop)]
    discord::note_start();
    let builder = tauri::Builder::default();
    // ★V230 (A-148): アプリを 1 つにする（Windows だけ）。**いちばん先に**入れる＝2 つ目の起動はここで 1 つ目へ引数を渡して終わる
    //  （下の setup〔設定のフォルダの移し・ログの書き先〕にもウィンドウにも届かない＝設定・オートセーブ・ログに書かない）
    #[cfg(windows)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
        if let Some(w) = app.get_webview_window("main") {
            let _ = w.unminimize();
            let _ = w.show();
            let _ = w.set_focus();
        }
        let args: Vec<String> = argv.into_iter().skip(1).collect();
        let a = opened::accept_args(&args, std::path::Path::new(&cwd));
        if !args.is_empty() {
            deliver_opened(app, "second", &a, true);
        }
    }));
    let app = builder
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            if let Ok(dir) = app.path().app_config_dir() {
                migrate_old_config_dir(&dir);
            }
            // U-1: アプリ内アップデート（デスクトップのみ）。**確認そのものはフロント側が
            // 明示的に呼んだときだけ走る**（ここで登録するのはコマンドの口だけで、通信は起きない）。
            // ⚙ の「起動時に更新を確認する」がオフなら、フロントは check() を呼ばない＝通信ゼロ。
            #[cfg(desktop)]
            app.handle()
                .plugin(tauri_plugin_updater::Builder::new().build())?;
            // V193 (A-95): Discord の表示のログの書き先を渡す**だけ**（ここではつながない＝起動を待たせない）。
            // つなぐのは、フロントが設定を読んでから呼ぶ discord_presence_set（オンのときだけスレッドが立つ）
            #[cfg(desktop)]
            if let Ok(dir) = app.path().app_config_dir() {
                let logs = dir.join("logs");
                discord::set_logger(move |line| {
                    let _ = fs::create_dir_all(&logs);
                    let _ = append_log_line(&logs, line);
                });
            }
            // ★V230 (A-148): 起動のときの引数（作品のファイル）を覚える。画面が起動の手続きのあとで受け取る
            accept_startup_args(app.handle());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            app_info,
            read_file_bytes,
            read_file_raw,
            scan_flipnote_folder,
            import_flipnotes,
            cancel_import,
            import_single_file,
            scan_library,
            library_stamp,
            list_recoverable,
            recover_project,
            scan_renamed_projects,
            fix_renamed_projects,
            probe_project_file,
            open_log_folder,
            reveal_exported_file,
            take_opened_files,
            opened_library_work,
            prepare_update_relaunch,
            cancel_update_relaunch,
            list_albums,
            create_album,
            rename_album,
            delete_album,
            delete_note,
            move_note,
            move_project,
            set_note_order,
            save_project,
            save_project_raw,
            create_project_raw,
            projects_taken,
            save_target_status,
            free_project_name,
            work_file_stamp,
            export_write,
            save_autosave,
            save_autosave_raw,
            load_autosave,
            clear_autosave,
            load_thumb,
            save_thumb,
            save_project_thumb,
            import_project_file,
            load_settings,
            save_settings,
            library_health,
            dir_exists,
            append_log,
            discord_presence_set,
            restart_after_update,
            kindwin::kind_window_open,
            kindwin::kind_window_close,
            kindwin::kind_window_title,
            kindwin::kind_window_focus_main
        ])
        // ★V244b (A-226): メモアニマの窓が消えたら、トーンとペンの種類の別ウィンドウも消す（見るだけ・ほかの窓の出来事には触らない）
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                kindwin::on_main_destroyed(window.app_handle());
            }
        })
        .build(tauri::generate_context!())
        .expect("error while running tauri application");
    // V193 (A-95): `.run(generate_context!())` を `.build(…)` ＋ `.run(|…|)` に分けただけ。
    // 閉じ方・アップデーター・終了の流れは変えない（イベントは見るだけ）。終わる瞬間に Discord の表示を消して切る
    //（待つのは discord::EXIT_WAIT まで。Discord 側も接続が閉じれば表示を消すので、これは念のため）
    app.run(|_app, event| {
        #[cfg(desktop)]
        if let tauri::RunEvent::Exit = event {
            discord::shutdown();
        }
        // ★V230 (A-148): Mac の Finder から開いた（起動のときと、開いている間）。file:// の URL だけを受ける
        #[cfg(target_os = "macos")]
        if let tauri::RunEvent::Opened { urls } = &event {
            let paths: Vec<std::path::PathBuf> = urls.iter().filter_map(|u| u.to_file_path().ok()).collect();
            let a = opened::accept_paths(paths);
            deliver_opened(_app, "finder", &a, true);
        }
        #[cfg(not(desktop))]
        let _ = event;
    });
}

#[cfg(test)]
mod v230_tests {
    use super::exported;
    use super::opened;
    use std::collections::VecDeque;

    /// ★O-7: `-` で始まるもの・フォルダ・無いパスは捨てる。相対パスは作業フォルダで解く・同じものは 1 回
    #[test]
    fn accept_args_filters() {
        let dir = std::env::temp_dir().join(format!("v230-args-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(dir.join("sub")).unwrap();
        std::fs::write(dir.join("a.memoanima"), b"A").unwrap();
        std::fs::write(dir.join("b.kwz"), b"B").unwrap();
        let abs_a = dir.join("a.memoanima").to_string_lossy().to_string();
        let args = vec![
            "--flag".to_string(),
            "-psn_0_123".to_string(),
            abs_a.clone(),
            "b.kwz".to_string(),
            "sub".to_string(),
            "nothing.memoanima".to_string(),
            abs_a.clone(),
            "".to_string(),
        ];
        let a = opened::accept_args(&args, &dir);
        assert_eq!(a.paths, vec![abs_a.clone(), dir.join("b.kwz").to_string_lossy().to_string()]);
        assert_eq!((a.flag, a.missing, a.folder, a.update), (3, 1, 1, 0));
        let line = opened::log_line("start", &a);
        assert!(!line.contains("memoanima\\") && !line.contains("a.memoanima") && !line.contains("b.kwz"), "記録に名前: {line}");
        assert_eq!(line, "[open] source=start accepted=2 dropped flag=3 missing=1 folder=1 update=0");
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ★更新のあとの開き直し: 印と同じ並び・期限の内だけ「開き直し」。並びが違う・期限切れ・空は違う
    #[test]
    fn update_marker() {
        let p = vec!["C:\\x\\A.memoanima".to_string()];
        let t = opened::marker_text(1000, &p);
        assert!(!t.contains("A.memoanima"), "印にパスを書いた");
        assert!(opened::marker_matches(&t, 1000, &p));
        assert!(opened::marker_matches(&t, 1000 + opened::MARKER_TTL_SECS, &p));
        assert!(!opened::marker_matches(&t, 1001 + opened::MARKER_TTL_SECS, &p), "期限切れ");
        assert!(opened::marker_matches(&t, 1010, &["c:\\X\\a.memoanima".to_string()]), "大文字小文字の違いは同じ");
        assert!(!opened::marker_matches(&t, 1010, &["C:\\x\\B.memoanima".to_string()]), "別のファイル");
        assert!(!opened::marker_matches(&t, 1010, &[]), "空");
        assert!(!opened::marker_matches("garbage", 1010, &p));
        assert!(!opened::marker_matches(&t, 999, &p), "未来の印");
    }

    /// ★受けたものは take で 1 回だけ（2 回乗せない）
    #[test]
    fn pending_take_once() {
        opened::push(&["x1".to_string(), "x2".to_string()]);
        opened::push(&["x2".to_string()]);
        let got = opened::take();
        assert!(got.contains(&"x1".to_string()) && got.iter().filter(|v| *v == "x2").count() == 1);
        assert!(opened::take().is_empty());
    }

    /// ★E-4: 開いてよいのは覚えた置き場だけ。21 件書いたら 1 件目は断る・同じ置き場はいちばん新しくなる
    #[test]
    fn exported_list_is_bounded() {
        let mut l = VecDeque::new();
        assert!(!exported::allowed(&l, "C:/out/a.mp4"), "何も書いていないのに開ける");
        for i in 1..=21 {
            exported::remember(&mut l, &format!("C:/out/{i}.mp4"));
        }
        assert_eq!(l.len(), exported::MAX);
        assert!(!exported::allowed(&l, "C:/out/1.mp4"), "21 件書いたあとの 1 件目が開ける");
        assert!(exported::allowed(&l, "C:/out/2.mp4") && exported::allowed(&l, "C:/out/21.mp4"));
        exported::remember(&mut l, "C:/out/2.mp4");
        exported::remember(&mut l, "C:/out/22.mp4");
        assert!(exported::allowed(&l, "C:/out/2.mp4"), "書き直した置き場がいちばん新しくならない");
        assert!(!exported::allowed(&l, "C:/out/3.mp4"));
        assert!(!exported::allowed(&l, "C:/out/2.mp4 "), "字が違うのに開ける");
    }

    /// ★E-4: export_write が first で作って書けた置き場を覚える・書けなかった置き場は覚えない・続きの塊（first: false）では覚えない
    #[test]
    fn export_write_remembers_only_first_success() {
        let dir = std::env::temp_dir().join(format!("v230-exp-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let ok = dir.join("a.gif").to_string_lossy().to_string();
        let tail = dir.join("b.gif").to_string_lossy().to_string();
        let bad = dir.join("no").join("c.gif").to_string_lossy().to_string();
        super::export_write(ok.clone(), vec![1, 2], true).unwrap();
        super::export_write(tail.clone(), vec![3], false).unwrap();
        assert!(super::export_write(bad.clone(), vec![4], true).is_err());
        let l = exported::list();
        assert!(exported::allowed(&l, &ok));
        assert!(!exported::allowed(&l, &tail), "続きの塊で覚えた");
        assert!(!exported::allowed(&l, &bad), "書けなかった置き場を覚えた");
        drop(l);
        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod v201_tests {
    use super::*;

    /// ★P-3: 封筒の形（[u32 LE 頭の長さ][{meta, path}][作品]・作品は 8 の倍数の位置から・頭の JSON は空白を除けば元のまま）
    #[test]
    fn autosave_payload_layout() {
        for (title, n) in [("", 0usize), ("作品", 1), ("ab", 7), ("長い名前の作品".repeat(9).as_str(), 1000)] {
            let meta = serde_json::json!({ "title": title, "album": "a", "askSaveTarget": false });
            let data: Vec<u8> = (0..n).map(|i| (i * 31 % 256) as u8).collect();
            let path = std::path::Path::new("C:\\x\\autosave\\current.asv");
            let b = pack_autosave_payload(&meta, path, &data);
            let hl = u32::from_le_bytes(b[0..4].try_into().unwrap()) as usize;
            assert_eq!((4 + hl) % 8, 0, "作品が 8 の倍数の位置から始まらない");
            let head: serde_json::Value = serde_json::from_slice(&b[4..4 + hl]).unwrap();
            assert_eq!(head["meta"], meta);
            assert_eq!(head["path"], "C:\\x\\autosave\\current.asv");
            assert_eq!(&b[4 + hl..], &data[..]);
            assert!(b[4..4 + hl].iter().rev().take_while(|&&c| c == b' ').count() < 8);
        }
    }

    /// ★P-4: オートセーブも、一時ファイルを書いている途中で失敗したら書きかけを残さない（前の世代はそのまま）
    #[test]
    fn autosave_write_failure_leaves_no_tmp() {
        static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "v201-lib-{}-{}",
            std::process::id(),
            N.fetch_add(1, std::sync::atomic::Ordering::SeqCst)
        ));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let names = || {
            let mut v: Vec<String> = fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name().to_string_lossy().to_string()).collect();
            v.sort();
            v
        };
        let dest = dir.join("current.asv");
        fs::write(&dest, b"PREV").unwrap();
        let e = atomic_replace_with(&dir, &dest, b"NEW", |p, _| {
            fs::write(p, b"HA")?;
            Err(std::io::Error::other("disk full"))
        })
        .unwrap_err();
        let left = names();
        let prev = fs::read(&dest).unwrap();
        // 本物の 1 手では今までどおり（前の世代は .bak・一時ファイルは残らない）
        atomic_replace(&dir, &dest, b"NEW").unwrap();
        let after = names();
        let now = fs::read(&dest).unwrap();
        let _ = fs::remove_dir_all(&dir);
        assert!(e.starts_with("書き込み失敗: "), "{e}");
        assert_eq!(left, vec!["current.asv"], "書きかけが残った");
        assert_eq!(prev, b"PREV");
        assert_eq!(after, vec!["current.asv", "current.asv.bak"]);
        assert_eq!(now, b"NEW");
    }

    /// AMAS1 を分ける形は前と同じ（印は 1 行目の JSON・作品はその後ろ全部）。壊れたものは None
    #[test]
    fn parse_autosave_same_as_before() {
        let mut f = AUTOSAVE_MAGIC.to_vec();
        f.extend_from_slice(br#"{"title":"t"}"#);
        f.push(b'\n');
        f.extend_from_slice(&[1, 2, 3, b'\n', 4]);
        let (m, d) = parse_autosave(&f).unwrap();
        assert_eq!(m["title"], "t");
        assert_eq!(d, &[1, 2, 3, b'\n', 4]);
        assert!(parse_autosave(b"AMAS2\n{}\nx").is_none());
        assert!(parse_autosave(b"AMAS1\n{not json\nx").is_none());
        assert!(parse_autosave(b"AMAS1\n{}").is_none());
    }
}

/// V207 (T・REQ_tauri_2_12.md §3 (2)): 更新の「版の確かめ」（tauri.conf.json の `plugins.updater.requireSignedVersion`）が、
/// updater の設定として**本当に読まれている**こと。updater の設定は知らないキーを黙って捨てるので、綴りを 1 文字誤ると
/// 「オンのつもりでオフ」のまま誰も気づけない。そこで tauri.conf.json の `plugins.updater` を updater の `Config` に通して見る。
/// 空振りしていないことも同じ試しの中で見る（綴りを変えた・false・キーが無い → どれも false）。
/// updater の crate はデスクトップだけ（Cargo.toml）なので、この試しも同じ cfg の下に置く
#[cfg(all(test, not(any(target_os = "android", target_os = "ios"))))]
mod v207_tests {
    fn updater_of(v: serde_json::Value) -> tauri_plugin_updater::Config {
        serde_json::from_value(v).expect("updater の設定として読めない")
    }

    #[test]
    fn require_signed_version_is_read_by_the_updater() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).expect("tauri.conf.json が読めない");
        let up = conf["plugins"]["updater"].clone();
        let c = updater_of(up.clone());
        assert!(c.require_signed_version, "requireSignedVersion が updater に読まれていない（綴り・版）");
        assert!(!c.allow_downgrades, "allowDowngrades がオンになっている（既定の false のまま書かない）");
        assert!(!c.dangerous_insecure_transport_protocol, "http の確認先を許している");
        assert_eq!(c.endpoints.len(), 2, "配信元が 2 つではない");
        assert_eq!(c.pubkey, up["pubkey"].as_str().unwrap_or(""), "公開鍵が tauri.conf.json と違う");
        // 空振りしていないこと（pubkey は必須・endpoints も入れる）
        let with = |key: Option<(&str, serde_json::Value)>| {
            let mut v = serde_json::json!({ "endpoints": up["endpoints"].clone(), "pubkey": up["pubkey"].clone() });
            if let Some((k, x)) = key {
                v[k] = x;
            }
            updater_of(v).require_signed_version
        };
        assert!(with(Some(("requireSignedVersion", serde_json::json!(true)))), "正しい綴りの true が読めない（試しが効いていない）");
        assert!(with(Some(("require-signed-version", serde_json::json!(true)))), "別名の綴りが読めない（updater の版が違う）");
        assert!(!with(Some(("requireSignedVersio", serde_json::json!(true)))), "綴りを 1 文字変えても true になった");
        assert!(!with(Some(("requireSignedversion", serde_json::json!(true)))), "大文字を 1 つ変えても true になった");
        assert!(!with(Some(("requireSignedVersion", serde_json::json!(false)))), "false を書いても true になった");
        assert!(!with(None), "キーが無くても true になった（既定が false ではない）");
    }
}
