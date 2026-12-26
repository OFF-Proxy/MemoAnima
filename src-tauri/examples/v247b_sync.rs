//! V247b の検査用の実行ファイル。**製品に入らない**（Cargo.toml の [[example]]・required-features = ["sync-dev"]）。
//!
//! scripts/v247b_smoke.ts が、同期の共通のコード（src/sync/）を、偽の預かり（scripts/v247_fake_sync.mjs）と
//! %TEMP% の下の合成のライブラリを相手に動かす。向き先は `http://127.0.0.1:<番号>` だけ（ほかは走らせる前に断る）。
//!
//!   v247b_sync sync   --origin http://127.0.0.1:N --token T --account A --lib DIR --state DIR --temp DIR --settings DIR
//!                     [--exclude 名前,名前] [--max N] [--crash-after-get N] [--crash-after-put N] [--confirm-deletes]
//!   v247b_sync restore --lib DIR --settings DIR   退避した物を全部戻す（戻した先の並びを出す）
//!   v247b_sync chunk  <file>               塊の長さとハッシュの並び（JSON）
//!   v247b_sync verify <file> <pv6|pv5>     送る前の確かめ（true／false）
//! 記録（道の種類・数・大きさ・断りの語・時間）は標準エラー・結果（Report の JSON）は標準出力の最後の 1 行。

#[path = "../src/sync/mod.rs"]
mod sync;

use std::collections::BTreeSet;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use animemo_lib::pclib;
use animemo_lib::pclib::syncops::{self, Refused};
use sync::engine::{Clock, Config, Engine, Library, Log};
use sync::transport::{Changes, Commit, Manifest, Result as TResult, Status, Transport, Version, Work};
use sync::transport_pc::PcTransport;

/// pclib の同期の口（`pclib::syncops`・V257a）で置く。新しく置くのは今の取り込み（`import_project_file`）
struct PcLib {
    root: PathBuf,
    root_s: String,
    settings: PathBuf,
}

fn split(path: &str) -> Result<(String, String), String> {
    let p = Path::new(path);
    let file = p.file_name().and_then(|n| n.to_str()).ok_or("名前が読めません")?;
    let album = p.parent().and_then(|d| d.file_name()).and_then(|n| n.to_str()).ok_or("アルバムが読めません")?;
    Ok((album.to_string(), file.to_string()))
}

/// 「手元が変わった・無くなった」は、次の回で決め直す。ほかの断りは語で返す
fn retry<T>(r: Result<T, Refused>) -> Result<Option<T>, String> {
    match r {
        Ok(v) => Ok(Some(v)),
        Err(Refused::Changed | Refused::Missing) => Ok(None),
        Err(e) => Err(e.word().to_string()),
    }
}

impl Library for PcLib {
    fn root(&self) -> &Path {
        &self.root
    }
    fn place_new(&mut self, album: &str, title: &str, src: &Path) -> Result<(String, String), String> {
        let album = if album.is_empty() { "同期" } else { album };
        let out = pclib::import_project_file(&self.root_s, album, title, &src.to_string_lossy(), &[])?;
        split(&out)
    }
    fn replace(&mut self, album: &str, file: &str, src: &Path, expect: &str) -> Result<Option<String>, String> {
        Ok(retry(syncops::replace_if(&self.root_s, album, file, src, expect))?.map(|()| file.to_string()))
    }
    fn rename(&mut self, album: &str, file: &str, new_album: &str, new_title: &str, expect: &str) -> Result<Option<(String, String)>, String> {
        retry(syncops::rename_if(&self.root_s, album, file, new_album, new_title, expect))
    }
    fn trash(&mut self, album: &str, file: &str, expect: &str) -> Result<bool, String> {
        Ok(retry(syncops::trash_if(&self.root_s, &self.settings, album, file, expect))?.is_some())
    }
}

struct RealClock;
impl Clock for RealClock {
    fn now(&self) -> u64 {
        SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
    }
    fn sleep(&self, secs: u64) {
        // 検査では待ちを縮める（1 秒を 10 ミリ秒に）
        std::thread::sleep(Duration::from_millis(secs * 10));
    }
}

struct StderrLog;
impl Log for StderrLog {
    fn line(&self, kind: &str, n: u64, bytes: u64, code: &str, ms: u64) {
        eprintln!("sync {kind} n={n} bytes={bytes} {code} {ms}ms");
    }
}

/// 途中で落とす形（指定の数の塊を受けた／送ったら、その場でプロセスを終える）
struct Crashing<T: Transport> {
    inner: T,
    gets: AtomicU64,
    puts: AtomicU64,
    crash_get: u64,
    crash_put: u64,
}

impl<T: Transport> Transport for Crashing<T> {
    fn status(&self) -> TResult<Status> {
        self.inner.status()
    }
    fn changes(&self, c: Option<&str>) -> TResult<Changes> {
        self.inner.changes(c)
    }
    fn blobs_missing(&self, h: &[String]) -> TResult<Vec<String>> {
        self.inner.blobs_missing(h)
    }
    fn blob_put(&self, s: &str, b: &[u8]) -> TResult<()> {
        let r = self.inner.blob_put(s, b);
        if self.crash_put != 0 && self.puts.fetch_add(1, Ordering::SeqCst) + 1 >= self.crash_put {
            std::process::exit(9);
        }
        r
    }
    fn blob_get(&self, s: &str) -> TResult<Vec<u8>> {
        let r = self.inner.blob_get(s);
        if self.crash_get != 0 && self.gets.fetch_add(1, Ordering::SeqCst) + 1 >= self.crash_get {
            std::process::exit(9);
        }
        r
    }
    fn commit(&self, id: &str, b: &Commit) -> TResult<Work> {
        self.inner.commit(id, b)
    }
    fn manifest(&self, id: &str, rev: Option<u32>) -> TResult<Manifest> {
        self.inner.manifest(id, rev)
    }
    fn delete(&self, id: &str, base_rev: u32) -> TResult<Work> {
        self.inner.delete(id, base_rev)
    }
    fn restore(&self, id: &str) -> TResult<Work> {
        self.inner.restore(id)
    }
    fn versions(&self, id: &str) -> TResult<Vec<Version>> {
        self.inner.versions(id)
    }
    fn version_restore(&self, id: &str, rev: u32) -> TResult<Work> {
        self.inner.version_restore(id, rev)
    }
}

fn arg(args: &[String], k: &str) -> Option<String> {
    args.iter().position(|a| a == k).and_then(|i| args.get(i + 1)).cloned()
}

fn need(args: &[String], k: &str) -> String {
    arg(args, k).unwrap_or_else(|| {
        eprintln!("{k} が要ります");
        std::process::exit(2)
    })
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    match args.first().map(String::as_str) {
        Some("chunk") => {
            let c = sync::chunk::chunk_file(Path::new(&args[1])).expect("読めません");
            let list: Vec<(u32, String)> = c.chunks.iter().map(|x| (x.len, x.sha.clone())).collect();
            println!("{}", serde_json::to_string(&list).unwrap());
        }
        Some("verify") => {
            println!("{}", sync::check::verify(Path::new(&args[1]), &args[2]).unwrap_or(false));
        }
        Some("sync") => {
            let origin = need(&args, "--origin");
            // 本物のギャラリーには何も頼まない（偽の預かりの 127.0.0.1 だけ）
            if !origin.starts_with("http://127.0.0.1:") {
                eprintln!("向き先は http://127.0.0.1:<番号> だけです");
                std::process::exit(2);
            }
            let root = PathBuf::from(need(&args, "--lib"));
            let mut lib = PcLib { root_s: root.to_string_lossy().to_string(), root, settings: PathBuf::from(need(&args, "--settings")) };
            let t = Crashing {
                inner: PcTransport::new(&origin, &need(&args, "--token")).expect("口を作れません"),
                gets: AtomicU64::new(0),
                puts: AtomicU64::new(0),
                crash_get: arg(&args, "--crash-after-get").and_then(|v| v.parse().ok()).unwrap_or(0),
                crash_put: arg(&args, "--crash-after-put").and_then(|v| v.parse().ok()).unwrap_or(0),
            };
            let state = PathBuf::from(need(&args, "--state"));
            let temp = PathBuf::from(need(&args, "--temp"));
            let excluded: BTreeSet<String> = arg(&args, "--exclude").map(|v| v.split(',').map(str::to_string).collect()).unwrap_or_default();
            let account = need(&args, "--account");
            let stop = AtomicBool::new(false);
            let cfg = Config { account: &account, state_dir: &state, temp_dir: &temp, excluded: &excluded, stop: &stop, max_works: arg(&args, "--max").and_then(|v| v.parse().ok()), confirm_deletes: args.iter().any(|a| a == "--confirm-deletes") };
            let report = Engine::run(&t, &mut lib, &RealClock, &StderrLog, &cfg);
            println!("{}", serde_json::to_string(&report).unwrap());
        }
        Some("restore") => {
            let lib = need(&args, "--lib");
            let settings = PathBuf::from(need(&args, "--settings"));
            let out: Vec<(String, String)> = syncops::trash_list(&settings)
                .expect("退避の置き場を読めません")
                .into_iter()
                .map(|x| syncops::restore_trash(&lib, &settings, &x.id).expect("戻せません"))
                .collect();
            println!("{}", serde_json::to_string(&out).unwrap());
        }
        _ => {
            eprintln!("使い方は冒頭の注釈");
            std::process::exit(2);
        }
    }
}
