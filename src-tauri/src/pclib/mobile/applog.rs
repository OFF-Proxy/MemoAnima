//! V220 (M-2b-1b・要件 docs/REQ_mobile_m2_editor.md §5-1 の 2・決-17・C5): **モバイルのログの口**（1 行足す）。
//!
//! ★置き場と回し方は [`super::log_line`] と同じ（`Dirs` の `logs`＝`app_config_dir/logs/memoanima.log`・1MB で回して 2 世代＝PC の
//!  `append_log_line`）。ファイル App から見えない所。取り出す道は書き出しと一緒に M-4。
//! ★Rust の側で、**制御文字と改行を落とす → 伏せる → 長さを切る** の順（[`clean`]）。切ってから伏せると、上限の境目にかかったパスが
//!  途中まで残る（伏せる字と一致しなくなる）ので、伏せてから切る。
//! ★伏せるもの: ライブラリ（`Dirs.lib`）と設定（`Dirs.config`）の置き場と、その 2 つの共通の親（入れ物の根＝iOS はアプリの
//!  コンテナ・Android はアプリのデータの根）。大小と区切り（`\` と `/`）の違いも拾う（PC の `redact_home` と同じ考え）。実の場所
//!  （`canonicalize`）が字と違うとき（シンボリックリンク・Windows の `\\?\`）は両方の字を伏せる。長いものから先に伏せる。
//!  入れ物の根は、深さが [`ROOT_MIN_DEPTH`] より浅いとき（`/`・`C:\`・`/data` のような誰のものでもない所）は伏せない（誤爆だけが増える）。
//! ★長さの上限は [`MAX_CHARS`] 字（文字の数・確かめ画面の記録は 200 字。こちらは例外の文などを 1 行で残すため少し長くした）。
//! ★作品名は呼ぶ側が渡さない（W-10・PC と同じ線引き）。ここは呼ぶ側が文面を決められないもの（例外の文）への保険。

use std::path::{Component, Path};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use super::{code, iotmp, Dirs, Refusal};

/// 1 行の上限（文字の数）
pub const MAX_CHARS: usize = 300;

/// 入れ物の根を伏せるのは、ふつうの名前の段がこれ以上あるときだけ
pub const ROOT_MIN_DEPTH: usize = 3;

/// 伏せたあとの字
pub const LIB_MARK: &str = "<lib>";
pub const CONFIG_MARK: &str = "<config>";
pub const ROOT_MARK: &str = "<app>";

/// ログの口の引数（contract.json の mobile_log_append.args）
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LogAppendArgs {
    pub line: String,
}

/// 2 つの場所の共通の親
fn common_parent(a: &Path, b: &Path) -> std::path::PathBuf {
    let mut out = std::path::PathBuf::new();
    for (x, y) in a.components().zip(b.components()) {
        if x != y {
            break;
        }
        out.push(x.as_os_str());
    }
    out
}

fn depth(p: &Path) -> usize {
    p.components().filter(|c| matches!(c, Component::Normal(_))).count()
}

/// 場所の字の形（そのまま・実の場所。Windows の `\\?\` は外す）
fn forms(p: &Path) -> Vec<String> {
    let mut v = vec![p.to_string_lossy().into_owned()];
    if let Ok(c) = p.canonicalize() {
        let s = c.to_string_lossy().into_owned();
        let s = s.strip_prefix(r"\\?\").map(String::from).unwrap_or(s);
        v.push(s);
    }
    v.retain(|s| s.len() >= 4);
    v
}

/// `needle` を大小と区切りの違いを無視して全部 `mark` にする（PC の `redact_home` と同じ考え・区切りは両方の向きで探す）
pub fn redact_one(text: &str, needle: &str, mark: &str) -> String {
    if needle.len() < 4 {
        return text.to_string();
    }
    let mut out = text.to_string();
    for n in [needle.replace('\\', "/"), needle.replace('/', "\\")] {
        let ln = n.to_lowercase();
        let mut from = 0usize;
        loop {
            let lower = out.to_lowercase();
            if lower.len() != out.len() {
                // 小文字化で長さが変わる字が混ざると位置がずれる。字ごとに比べる遅い道で探す
                match find_fold(&out[from..], &n) {
                    Some((s, e)) => {
                        out.replace_range(from + s..from + e, mark);
                        from += s + mark.len();
                        continue;
                    }
                    None => break,
                }
            }
            let Some(rel) = lower[from..].find(&ln) else { break };
            let at = from + rel;
            let end = at + n.len();
            if !out.is_char_boundary(at) || !out.is_char_boundary(end) {
                break;
            }
            out.replace_range(at..end, mark);
            from = at + mark.len();
        }
    }
    out
}

/// 字ごとに大小を無視して比べる（小文字化で長さが変わる字が混ざったとき）。見つかった範囲（バイト）
fn find_fold(hay: &str, needle: &str) -> Option<(usize, usize)> {
    let nc: Vec<char> = needle.chars().flat_map(|c| c.to_lowercase()).collect();
    let idx: Vec<(usize, char)> = hay.char_indices().collect();
    'outer: for i in 0..idx.len() {
        let mut k = 0usize;
        let mut j = i;
        while k < nc.len() {
            if j >= idx.len() {
                continue 'outer;
            }
            for lc in idx[j].1.to_lowercase() {
                if k >= nc.len() || lc != nc[k] {
                    continue 'outer;
                }
                k += 1;
            }
            j += 1;
        }
        let end = if j < idx.len() { idx[j].0 } else { hay.len() };
        return Some((idx[i].0, end));
    }
    None
}

/// ★1 行にする: 制御文字と改行（行と段落の区切り U+2028・U+2029 も）を落とす → 置き場と入れ物の根を伏せる → 長さを切る
pub fn clean(d: &Dirs, line: &str) -> String {
    let flat: String = line.chars().filter(|c| !c.is_control() && *c != '\u{2028}' && *c != '\u{2029}').collect();
    let mut targets: Vec<(String, &str)> = Vec::new();
    for s in forms(&d.lib) {
        targets.push((s, LIB_MARK));
    }
    for s in forms(&d.config) {
        targets.push((s, CONFIG_MARK));
    }
    let lib_real = d.lib.canonicalize().unwrap_or_else(|_| d.lib.clone());
    let cfg_real = d.config.canonicalize().unwrap_or_else(|_| d.config.clone());
    for root in [common_parent(&d.lib, &d.config), common_parent(&lib_real, &cfg_real)] {
        if depth(&root) >= ROOT_MIN_DEPTH {
            for s in forms(&root) {
                targets.push((s, ROOT_MARK));
            }
        }
    }
    // 長いものから（ライブラリが入れ物の根の中にあるとき、先に根を伏せるとライブラリの字が残らないが、どれかが分からなくなる）
    targets.sort_by(|a, b| b.0.len().cmp(&a.0.len()));
    let mut out = flat;
    for (s, mark) in &targets {
        out = redact_one(&out, s, mark);
    }
    out.chars().take(MAX_CHARS).collect()
}

/// ★1 行足す（置き場と回し方は log_line と同じ）
pub fn append(d: &Dirs, line: &str) -> Result<(), Refusal> {
    let l = stamped(SystemTime::now(), &clean(d, line));
    std::fs::create_dir_all(&d.logs).map_err(|_| Refusal(code::IO))?;
    crate::append_log_line(&d.logs, &l).map_err(|_| Refusal(code::IO))
}

// ---------------- V245w (A-268): 行の頭の時刻・起動の行の端末の語・記録の書き出し ----------------

/// 世界時の年月日と時分秒（置き換えの crate を足さない。日付は Howard Hinnant の civil_from_days）
pub fn utc_stamp(t: SystemTime) -> String {
    let s = t.duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) as i64;
    let (days, rem) = (s.div_euclid(86_400), s.rem_euclid(86_400));
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}T{:02}:{:02}:{:02}Z", rem / 3600, rem / 60 % 60, rem % 60)
}

/// モバイルの行の形＝「時刻 本文」（PC の記録の形は変えない）
pub fn stamped(t: SystemTime, line: &str) -> String {
    format!("{} {line}", utc_stamp(t))
}

/// 起動の行の印（JS が付ける）。この印の行にだけ、端末の語を Rust が足す
pub const BOOT_MARK: &str = "[boot] ";

/// このプロセスで何回目のページの読み込みか（2 以上＝アプリを終わらせずにページだけ読み直された）
static BOOT_LOADS: AtomicU64 = AtomicU64::new(0);

/// 起動の行に足す語（load・OS と版・端末の種類・メモリ）。端末の語は分かるものだけ
pub fn boot_line(line: &str, load: u64, device: &str) -> String {
    let mut out = format!("{line} load={load}");
    if !device.is_empty() {
        out.push(' ');
        out.push_str(device);
    }
    out
}

pub fn next_load() -> u64 {
    BOOT_LOADS.fetch_add(1, Ordering::SeqCst) + 1
}

#[cfg(target_os = "ios")]
fn sysctl_bytes(name: &std::ffi::CStr) -> Option<Vec<u8>> {
    extern "C" {
        fn sysctlbyname(name: *const std::os::raw::c_char, oldp: *mut std::ffi::c_void, oldlenp: *mut usize, newp: *mut std::ffi::c_void, newlen: usize) -> std::os::raw::c_int;
    }
    let mut buf = vec![0u8; 128];
    let mut len = buf.len();
    // SAFETY: 名前は NUL で終わる・len はバッファの大きさ・読むだけ
    let r = unsafe { sysctlbyname(name.as_ptr(), buf.as_mut_ptr().cast(), &mut len, std::ptr::null_mut(), 0) };
    if r != 0 || len > buf.len() {
        return None;
    }
    buf.truncate(len);
    Some(buf)
}

/// 端末の語（iOS だけ。Android は画面の側が UA から足す）
pub fn device_words() -> String {
    #[cfg(target_os = "ios")]
    {
        let text = |n: &std::ffi::CStr| sysctl_bytes(n).map(|b| String::from_utf8_lossy(&b).trim_end_matches('\0').to_string());
        let os = std::env::var("SIMULATOR_RUNTIME_VERSION").ok().or_else(|| text(c"kern.osproductversion")).unwrap_or_default();
        let model = std::env::var("SIMULATOR_MODEL_IDENTIFIER").map(|m| format!("{m}(sim)")).ok().or_else(|| text(c"hw.machine")).unwrap_or_default();
        let mem = sysctl_bytes(c"hw.memsize").and_then(|b| b.get(..8).map(|x| u64::from_ne_bytes(x.try_into().unwrap_or_default()))).unwrap_or(0);
        format!("os=iOS {os} model={model} mem={}MB", mem / 1_048_576)
    }
    #[cfg(not(target_os = "ios"))]
    {
        String::new()
    }
}

/// 書き出すファイルの名前の形（拡張子の前）＝memoanima-log-<8 桁>-<6 桁>。ほかの字は受けない
pub fn check_export_name(name: &str) -> Result<(), Refusal> {
    let ok = name.strip_prefix("memoanima-log-").is_some_and(|r| {
        let b = r.as_bytes();
        b.len() == 15 && b[8] == b'-' && b.iter().enumerate().all(|(i, c)| i == 8 || c.is_ascii_digit())
    });
    if ok {
        Ok(())
    } else {
        Err(Refusal(code::BAD_REQUEST))
    }
}

/// 記録の 1 世代を読む。無ければ空。★リンク（と普通のファイルでない物）は読まない
fn read_generation(p: &Path) -> Vec<u8> {
    match std::fs::symlink_metadata(p) {
        Ok(m) if m.is_file() => std::fs::read(p).unwrap_or_default(),
        _ => Vec::new(),
    }
}

/// ★記録の 2 世代（古い方 → 新しい方）を 1 つのテキストにして、出し入れの一時の場所へ置き、名札を返す。
///  頭の行（版・ビルドの番号・端末の語・書き出した時刻）は記録が 1 行も無くても入る。場所は Rust が決める
pub fn export(d: &Dirs, io: &iotmp::IoDirs, name: &str, version: &str, build: &str, device: &str, now: SystemTime) -> Result<String, Refusal> {
    check_export_name(name)?;
    let mut text = String::from("\u{feff}");
    text.push_str("MemoAnima log\n");
    text.push_str(&format!("app={version} build={build}\n"));
    text.push_str(&format!("{}\n", if device.is_empty() { "device=see [boot] lines" } else { device }));
    text.push_str(&format!("exported={}\n\n", utc_stamp(now)));
    let mut bytes = text.into_bytes();
    bytes.extend(read_generation(&d.logs.join("memoanima.log.1")));
    bytes.extend(read_generation(&d.logs.join("memoanima.log")));
    let tag = iotmp::out_begin(io, "txt")?;
    let done = bytes
        .chunks(iotmp::PIECE_MAX)
        .enumerate()
        .try_for_each(|(i, c)| iotmp::out_write(io, &tag, (i * iotmp::PIECE_MAX) as u64, c))
        .and_then(|()| iotmp::out_finish(io, &tag, name).map(drop));
    match done {
        Ok(()) => Ok(tag),
        Err(e) => {
            let _ = iotmp::out_abort(io, &tag);
            Err(e)
        }
    }
}

/// ログの書き出しの引数（contract.json の mobile_log_export.args）
#[derive(Clone, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct LogExportArgs {
    pub name: String,
}

/// メモリの警告の行は 10 秒に 1 行まで
pub const MEMORY_WARN_GAP: std::time::Duration = std::time::Duration::from_secs(10);
pub fn memory_warn_due(last: Option<SystemTime>, now: SystemTime) -> bool {
    last.is_none_or(|t| now.duration_since(t).is_ok_and(|g| g >= MEMORY_WARN_GAP))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::path::PathBuf;
    static N: AtomicU64 = AtomicU64::new(0);

    fn tmp(tag: &str) -> PathBuf {
        let p = std::env::temp_dir().join(format!("v220-log-{tag}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        p
    }
    /// iOS の形: ライブラリは入れ物の根の Documents・設定は Library/Application Support の下
    fn ios_like(root: &Path) -> Dirs {
        let app = root.join("Containers").join("Data").join("Application").join("0A1B2C3D-UUID");
        let lib = app.join("Documents");
        let config = app.join("Library").join("Application Support").join("com.arcana.memoanima");
        fs::create_dir_all(&lib).unwrap();
        fs::create_dir_all(&config).unwrap();
        Dirs::under(lib, &config)
    }
    fn written(d: &Dirs) -> String {
        fs::read_to_string(d.logs.join("memoanima.log")).unwrap()
    }
    fn app_root(d: &Dirs) -> PathBuf {
        common_parent(&d.lib, &d.config)
    }

    /// ★ライブラリ・設定・入れ物の根のパスが残らない（大小・区切りの違いも）。改行を渡しても 1 行
    #[test]
    fn paths_never_reach_the_log() {
        let root = tmp("paths");
        let d = ios_like(&root);
        let lib = d.lib.to_string_lossy().into_owned();
        let cfg = d.config.to_string_lossy().into_owned();
        let app = app_root(&d).to_string_lossy().into_owned();
        let line = format!(
            "open failed {lib}/A/w.memoanima;\ncfg={cfg}\r\nroot={}{}tmp {} {}",
            app.to_uppercase(),
            std::path::MAIN_SEPARATOR,
            lib.replace('\\', "/"),
            cfg.replace('/', "\\")
        );
        append(&d, &line).unwrap();
        append(&d, "second\u{2028}line\u{0}x").unwrap();
        let s = written(&d);
        assert_eq!(s.lines().count(), 2, "改行で行が割れた: {s:?}");
        let low = s.to_lowercase().replace('\\', "/");
        for p in [&lib, &cfg, &app] {
            assert!(!low.contains(&p.to_lowercase().replace('\\', "/")), "パスが残った: {p}\n{s}");
        }
        // 入れ物の根の下の、根より上の段（UUID）も残らない
        assert!(!s.contains("0A1B2C3D-UUID") && !s.to_lowercase().contains("0a1b2c3d-uuid"), "{s}");
        assert!(s.contains(LIB_MARK) && s.contains(CONFIG_MARK) && s.contains(ROOT_MARK), "{s}");
        assert!(s.lines().nth(1).unwrap().ends_with("Z secondlinex"), "{s}");
        let _ = fs::remove_dir_all(&root);
    }

    /// ★上限の境目にパスがかかる行でも、パスの頭が残らない（伏せてから切る）。上限は MAX_CHARS 字
    #[test]
    fn path_at_the_cut_is_redacted_first() {
        let root = tmp("cut");
        let d = ios_like(&root);
        let lib = d.lib.to_string_lossy().into_owned();
        let app = app_root(&d).to_string_lossy().into_owned();
        for pad in 0..MAX_CHARS {
            let line = format!("{}{lib}{}", "a".repeat(pad), "z".repeat(10));
            let c = clean(&d, &line);
            assert!(c.chars().count() <= MAX_CHARS);
            // パスのどの頭も（4 字以上）残らない
            let low = c.to_lowercase().replace('\\', "/");
            let al = app.to_lowercase().replace('\\', "/");
            let tail_len = (MAX_CHARS.saturating_sub(pad)).min(al.len());
            if tail_len >= 8 {
                let head: String = al.chars().take(tail_len).collect();
                assert!(!low.contains(&head), "pad={pad}: パスの頭が残った: {c}");
            }
        }
        let long: String = "あ".repeat(MAX_CHARS + 50);
        assert_eq!(clean(&d, &long).chars().count(), MAX_CHARS);
        let _ = fs::remove_dir_all(&root);
    }

    /// 入れ物の根が浅い（誰のものでもない所）ときは、根を伏せない（ライブラリと設定は伏せる）
    #[test]
    fn shallow_root_is_not_redacted() {
        let d = Dirs::under(PathBuf::from("/data/lib"), Path::new("/data/cfg"));
        let c = clean(&d, "x /data/lib/a /data/cfg/b /data/other");
        assert_eq!(c, "x <lib>/a <config>/b /data/other");
    }

    /// V245w: 時刻の形・起動の行に足す語・警告の間隔
    #[test]
    fn v245w_stamp_boot_and_warning_gap() {
        let at = |s: u64| UNIX_EPOCH + std::time::Duration::from_secs(s);
        assert_eq!(utc_stamp(at(0)), "1970-01-01T00:00:00Z");
        assert_eq!(utc_stamp(at(951_827_696)), "2000-02-29T12:34:56Z");
        assert_eq!(utc_stamp(at(1_798_070_399)), "2026-12-23T23:59:59Z");
        assert_eq!(utc_stamp(at(1_798_070_400)), "2026-12-24T00:00:00Z");
        assert_eq!(boot_line("[boot] n=3", 2, "os=iOS 26.0"), "[boot] n=3 load=2 os=iOS 26.0");
        assert_eq!(boot_line("[boot] n=3", 1, ""), "[boot] n=3 load=1");
        assert!(memory_warn_due(None, at(100)));
        assert!(!memory_warn_due(Some(at(100)), at(109)));
        assert!(memory_warn_due(Some(at(100)), at(110)));
    }

    /// V245w: 書き出し＝2 世代の順・空の記録・名札の形・名前の形・リンクを読まない
    #[test]
    fn v245w_export() {
        let root = tmp("export");
        let d = ios_like(&root);
        let io = iotmp::IoDirs::under(&root.join("cache"));
        let name = "memoanima-log-20261224-010203";
        let body = |tag: &str| fs::read_to_string(io.out().join(tag).join(format!("{name}.txt"))).unwrap();
        let empty = export(&d, &io, name, "2.0.1", "950", "", UNIX_EPOCH).unwrap();
        iotmp::check_tag(&empty).unwrap();
        assert_eq!(body(&empty), "\u{feff}MemoAnima log\napp=2.0.1 build=950\ndevice=see [boot] lines\nexported=1970-01-01T00:00:00Z\n\n");
        fs::create_dir_all(&d.logs).unwrap();
        fs::write(d.logs.join("memoanima.log.1"), "old\n").unwrap();
        append(&d, "new").unwrap();
        let s = body(&export(&d, &io, name, "2.0.1", "950", "os=x", UNIX_EPOCH).unwrap());
        assert!(s.find("old\n").unwrap() < s.find("Z new\n").unwrap(), "{s}");
        for bad in ["", "memoanima-log-2026122-010203", "../x", "memoanima-log-20261224-010203/..", "memoanima-log-20261224-01020a"] {
            assert!(export(&d, &io, bad, "v", "b", "", UNIX_EPOCH).is_err(), "{bad}");
        }
        #[cfg(unix)]
        {
            fs::write(root.join("secret"), "SECRET\n").unwrap();
            fs::remove_file(d.logs.join("memoanima.log.1")).unwrap();
            std::os::unix::fs::symlink(root.join("secret"), d.logs.join("memoanima.log.1")).unwrap();
            let s = body(&export(&d, &io, name, "v", "b", "", UNIX_EPOCH).unwrap());
            assert!(!s.contains("SECRET") && s.contains("Z new\n"), "{s}");
        }
        let _ = fs::remove_dir_all(&root);
    }

    /// 伏せ方: 大小と区切りの違い・小文字にすると長さが変わる字が混ざっても
    #[test]
    fn redact_one_folds_case_and_separators() {
        assert_eq!(redact_one(r"a Q:\Users\Me\x b", "q:/users/me", "<u>"), r"a <u>\x b");
        assert_eq!(redact_one("İ /Var/Mobile/x", "/var/mobile", "<u>"), "İ <u>/x");
        assert_eq!(redact_one("abc", "ab", "<u>"), "abc", "短すぎるものは伏せない");
    }
}
