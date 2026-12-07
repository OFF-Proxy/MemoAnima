//! V229 (M-4): 出し入れ（io.rs・zipio.rs）の単体テスト。置き場は %TEMP% の下（作者のライブラリ・設定に届かない＝P-0）。
//! どの試しも、わざと壊した形で赤になる側（断る・戻す）を同じ試しの中で見る。
use std::fs;
use std::io::{Cursor, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use sha2::{Digest, Sha256};

use super::iotmp::{self as mio, IoDirs, Kind};
use super::zipio::{self, ExportAllJob, ZipWriter};
use super::{code, Dirs};
use crate::pclib::load_index;

static N: AtomicU64 = AtomicU64::new(0);
/// ★V237 (A-181): 受け取りを引き取る画面の印（試しの中では 1 つの画面）
const SESSION: &str = "s1";

struct T {
    base: PathBuf,
    d: Dirs,
    io: IoDirs,
}
impl T {
    fn new(tag: &str) -> T {
        let base = std::env::temp_dir().join(format!("v229-io-{tag}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        let _ = fs::remove_dir_all(&base);
        let lib = base.join("lib");
        fs::create_dir_all(&lib).unwrap();
        let d = Dirs::under(lib, &base.join("config"));
        let io = IoDirs::under(&base.join("cache"));
        T { base, d, io }
    }
    fn album(&self, a: &str) -> PathBuf {
        let p = self.d.lib.join(a);
        fs::create_dir_all(&p).unwrap();
        p
    }
    fn ready(&self) {
        fs::create_dir_all(&self.d.config).unwrap();
        fs::write(self.d.config.join("settings.json"), r#"{"mobileLibraryReady":true}"#).unwrap();
    }
}
impl Drop for T {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.base);
    }
}

fn sha(b: &[u8]) -> String {
    hex::encode(Sha256::digest(b))
}
fn gz(b: &[u8]) -> Vec<u8> {
    let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::default());
    e.write_all(b).unwrap();
    e.finish().unwrap()
}
/// PV6 の形（gzip の頭・塊・トレーラ）
fn pv6(id: &str) -> Vec<u8> {
    let h = gz(format!(r#"{{"magic":"ANIMEMO","version":6,"id":"{id}"}}"#).as_bytes());
    let blobs = b"BLOBDATA".to_vec();
    let mut v = h.clone();
    v.extend_from_slice(&blobs);
    v.extend_from_slice(b"AMPV6END");
    v.extend_from_slice(&(h.len() as u32).to_le_bytes());
    v.extend_from_slice(&(blobs.len() as u32).to_le_bytes());
    v
}
fn pv5() -> Vec<u8> {
    gz(br#"{"magic":"ANIMEMO","version":5,"frames":[]}"#)
}
const KWZ: &[u8] = b"KFH\x14kwz-body-0123456789";
const PPM: &[u8] = b"PARAppm-body";

/// 小さな zip の書き手（試しの zip を作る。`deflate` なら圧縮・`flags` で暗号の印など・`attr` で外部属性）
fn zip_of(entries: &[(&str, &[u8], bool, u16, u32)]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut cd = Vec::new();
    for (name, data, deflate, flags, attr) in entries {
        let body = if *deflate {
            let mut e = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
            e.write_all(data).unwrap();
            e.finish().unwrap()
        } else {
            data.to_vec()
        };
        let crc = zipio::crc32_update(0, data);
        let off = out.len() as u32;
        let method: u16 = if *deflate { 8 } else { 0 };
        let mut lh = Vec::new();
        lh.extend_from_slice(b"PK\x03\x04");
        lh.extend_from_slice(&20u16.to_le_bytes());
        lh.extend_from_slice(&flags.to_le_bytes());
        lh.extend_from_slice(&method.to_le_bytes());
        lh.extend_from_slice(&[0, 0, 0x21, 0]);
        lh.extend_from_slice(&crc.to_le_bytes());
        lh.extend_from_slice(&(body.len() as u32).to_le_bytes());
        lh.extend_from_slice(&(data.len() as u32).to_le_bytes());
        lh.extend_from_slice(&(name.len() as u16).to_le_bytes());
        lh.extend_from_slice(&0u16.to_le_bytes());
        lh.extend_from_slice(name.as_bytes());
        out.extend_from_slice(&lh);
        out.extend_from_slice(&body);
        cd.extend_from_slice(b"PK\x01\x02");
        cd.extend_from_slice(&((3u16 << 8) | 20).to_le_bytes());
        cd.extend_from_slice(&20u16.to_le_bytes());
        cd.extend_from_slice(&flags.to_le_bytes());
        cd.extend_from_slice(&method.to_le_bytes());
        cd.extend_from_slice(&[0, 0, 0x21, 0]);
        cd.extend_from_slice(&crc.to_le_bytes());
        cd.extend_from_slice(&(body.len() as u32).to_le_bytes());
        cd.extend_from_slice(&(data.len() as u32).to_le_bytes());
        cd.extend_from_slice(&(name.len() as u16).to_le_bytes());
        cd.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 0]);
        cd.extend_from_slice(&attr.to_le_bytes());
        cd.extend_from_slice(&off.to_le_bytes());
        cd.extend_from_slice(name.as_bytes());
    }
    let cd_off = out.len() as u32;
    out.extend_from_slice(&cd);
    out.extend_from_slice(b"PK\x05\x06\0\0\0\0");
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(cd.len() as u32).to_le_bytes());
    out.extend_from_slice(&cd_off.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}
fn plain(entries: &[(&str, &[u8])]) -> Vec<u8> {
    zip_of(&entries.iter().map(|(n, d)| (*n, *d, false, 0x0800u16, 0o100644u32 << 16)).collect::<Vec<_>>())
}

fn files_in(root: &Path) -> Vec<String> {
    fn walk(root: &Path, p: &Path, out: &mut Vec<String>) {
        let Ok(rd) = fs::read_dir(p) else { return };
        for e in rd.flatten() {
            let q = e.path();
            if q.is_dir() {
                walk(root, &q, out);
            } else {
                out.push(q.strip_prefix(root).unwrap().to_string_lossy().replace('\\', "/"));
            }
        }
    }
    let mut v = Vec::new();
    walk(root, root, &mut v);
    v.sort();
    v
}

// ---------------- 書き出しの一時ファイル ----------------

#[test]
fn out_file_begin_write_finish_abort() {
    let t = T::new("out");
    let tag = mio::out_begin(&t.io, "mp4").unwrap();
    mio::check_tag(&tag).unwrap();
    mio::out_write(&t.io, &tag, 4, b"WXYZ").unwrap();
    mio::out_write(&t.io, &tag, 0, b"ABCD").unwrap();
    // 終える前は渡せない
    assert_eq!(mio::out_finished(&t.io, &tag).unwrap_err().0, code::TARGET_MISSING);
    assert_eq!(mio::out_finish(&t.io, &tag, "あいう/作品").unwrap(), 8);
    let (p, n) = mio::out_finished(&t.io, &tag).unwrap();
    assert_eq!(fs::read(&p).unwrap(), b"ABCDWXYZ");
    assert_eq!(n, "あいう_作品.mp4");
    // 名札の形でない・知らない拡張子・4MiB を超える塊は断る（パスを組む前）
    assert_eq!(mio::out_write(&t.io, "../../x", 0, b"a").unwrap_err().0, code::BAD_REQUEST);
    assert_eq!(mio::out_write(&t.io, "0123456789ABCDEF", 0, b"a").unwrap_err().0, code::BAD_REQUEST);
    assert_eq!(mio::out_begin(&t.io, "exe").unwrap_err().0, code::BAD_REQUEST);
    assert_eq!(mio::out_write(&t.io, &tag, 0, &vec![0u8; mio::PIECE_MAX + 1]).unwrap_err().0, code::TOO_LARGE);
    // やめると名札のフォルダごと消える
    let t2 = mio::out_begin(&t.io, "gif").unwrap();
    mio::out_write(&t.io, &t2, 0, b"GIF89a").unwrap();
    mio::out_abort(&t.io, &t2).unwrap();
    assert!(!t.io.out().join(&t2).exists());
    mio::out_abort(&t.io, &t2).unwrap(); // 2 回目は何もしない
}

#[test]
fn cleanup_removes_unfinished_at_startup_and_old_ones() {
    let t = T::new("clean");
    let done = mio::out_begin(&t.io, "mp4").unwrap();
    mio::out_finish(&t.io, &done, "a").unwrap();
    let part = mio::out_begin(&t.io, "mp4").unwrap();
    let recv = mio::in_put(&t.io, "x.memoanima", &pv6("i"), true).unwrap();
    // 起動でないとき: 新しいものは残す
    assert_eq!(mio::cleanup(&t.io, false, SystemTime::now()).unwrap().removed, 0);
    // 起動: 書きかけ（data.part）だけ消える。終えたもの・受け取ったものは残る
    assert_eq!(mio::cleanup(&t.io, true, SystemTime::now()).unwrap().removed, 1);
    assert!(!t.io.out().join(&part).exists() && t.io.out().join(&done).exists() && t.io.inbox().join(&recv).exists());
    // 24 時間より古いものは消える。★V237 (A-181): 受け取りの印が残っている物（選ぶ箱を通り終えていない受け取り）は古くても残す
    let later = SystemTime::now() + Duration::from_secs(25 * 3600);
    assert_eq!(mio::cleanup(&t.io, false, later).unwrap().removed, 1);
    assert!(!t.io.out().join(&done).exists() && t.io.inbox().join(&recv).exists());
    // 印が外れた（取り込み・［やめる］で名札ごと消える以外に、上限で外れた）物は、古ければ消える
    fs::remove_file(t.io.inbox().join(&recv).join(mio::RECV_MARK)).unwrap();
    assert_eq!(mio::cleanup(&t.io, false, later).unwrap().removed, 1);
    assert!(!t.io.inbox().join(&recv).exists());
    // 名札の形でないフォルダには触らない
    fs::create_dir_all(t.io.out().join("keep-me")).unwrap();
    mio::cleanup(&t.io, true, later).unwrap();
    assert!(t.io.out().join("keep-me").exists());
}

#[test]
fn out_copy_work_copies_bytes_and_keeps_library() {
    let t = T::new("copy");
    let a = t.album("A");
    let body = pv6("w1");
    fs::write(a.join("作品.memoanima"), &body).unwrap();
    let tag = mio::out_copy_work(&t.d, &t.io, "A", "作品.memoanima").unwrap();
    let (p, n) = mio::out_finished(&t.io, &tag).unwrap();
    assert_eq!((fs::read(&p).unwrap(), n.as_str()), (body.clone(), "作品.memoanima"));
    assert_eq!(fs::read(a.join("作品.memoanima")).unwrap(), body);
    assert_eq!(mio::out_copy_work(&t.d, &t.io, "A", "../x.memoanima").unwrap_err().0, code::BAD_NAME);
    assert_eq!(mio::mime_of("memoanima"), "application/octet-stream");
}

// ---------------- 中身で見分ける ----------------

#[test]
fn sniff_by_content_not_name() {
    let cases: Vec<(Vec<u8>, Kind)> = vec![
        (pv6("a"), Kind::WorkPv6),
        (pv5(), Kind::WorkPv5),
        (KWZ.to_vec(), Kind::Kwz),
        (PPM.to_vec(), Kind::Ppm),
        (plain(&[("a.kwz", KWZ)]), Kind::Zip),
        (b"\x89PNG\r\n\x1a\n0000".to_vec(), Kind::Png),
        (vec![0xff, 0xd8, 0xff, 0xe1, 0, 0], Kind::Jpeg),
        (b"\0\0\0\x18ftypheic\0\0\0\0mif1".to_vec(), Kind::Heic),
        (b"\0\0\0\x18ftypM4A \0\0\0\0isom".to_vec(), Kind::Isom),
        (b"RIFF\0\0\0\0WAVEfmt ".to_vec(), Kind::Wav),
        (b"OggS\0\x02".to_vec(), Kind::Ogg),
        (b"ID3\x04\0\0".to_vec(), Kind::Mp3),
        (vec![0x1a, 0x45, 0xdf, 0xa3, 1], Kind::Matroska),
        (gz(b"{\"other\":1}"), Kind::Unknown),
        (b"%PDF-1.7".to_vec(), Kind::Unknown),
        // 反証: 終わりの印だけ合っても長さが合わない PV6 は作品ではない
        ({
            let mut v = pv6("b");
            v.insert(20, 0);
            v
        }, Kind::Unknown),
    ];
    for (b, want) in cases {
        let got = mio::sniff_reader(&mut Cursor::new(&b), b.len() as u64);
        assert_eq!(got, want, "{:?}", &b[..std::cmp::min(8, b.len())]);
    }
}

#[test]
fn sniff_gate_refuses_before_reading_media() {
    let t = T::new("gate");
    let p = t.base.join("big.png");
    let f = fs::File::create(&p).unwrap();
    f.set_len(mio::MEDIA_MAX + 1).unwrap();
    drop(f);
    // 頭が無い（0 で埋めた）＝見分けられない物は作品の門番（512MiB）で見る。PNG の頭を付けると 64MiB で断る
    assert!(mio::sniff_path(&p).is_ok());
    let mut f = fs::OpenOptions::new().write(true).open(&p).unwrap();
    f.write_all(b"\x89PNG\r\n\x1a\n").unwrap();
    drop(f);
    assert_eq!(mio::sniff_path(&p).unwrap_err().0, code::TOO_LARGE);
}

// ---------------- ライブラリへ写す ----------------

#[test]
fn import_work_keeps_bytes_names_and_collisions() {
    let t = T::new("imp");
    t.album("A");
    let body = pv6("same-id");
    // .memoanima.gz は .memoanima に・ぶつかったら「名前 (2)」・IDも中身も同じ
    let a = mio::in_put(&t.io, "絵.memoanima.gz", &body, false).unwrap();
    let r = mio::in_import(&t.d, &t.io, &a, "A", "取り込んだ作品").unwrap();
    assert_eq!(r.placed[0].name, "絵.memoanima");
    let b = mio::in_put(&t.io, "絵.memoanima", &body, false).unwrap();
    assert_eq!(mio::in_import(&t.d, &t.io, &b, "A", "取り込んだ作品").unwrap().placed[0].name, "絵 (2).memoanima");
    assert_eq!(sha(&fs::read(t.d.lib.join("A/絵 (2).memoanima")).unwrap()), sha(&body));
    // 名前の無い受け取り・違う拡張子・旧拡張子
    let c = mio::in_put(&t.io, "", &pv5(), false).unwrap();
    assert_eq!(mio::in_import(&t.d, &t.io, &c, "A", "取り込んだ作品").unwrap().placed[0].name, "取り込んだ作品.memoanima");
    let d2 = mio::in_put(&t.io, "古い.animemo", &pv5(), false).unwrap();
    assert_eq!(mio::in_import(&t.d, &t.io, &d2, "A", "x").unwrap().placed[0].name, "古い.animemo");
    let e = mio::in_put(&t.io, "download.bin", &pv6("x"), false).unwrap();
    assert_eq!(mio::in_import(&t.d, &t.io, &e, "A", "x").unwrap().placed[0].name, "download.memoanima");
    // 取り込み終わったものは一時の場所から消える
    assert!(!t.io.inbox().join(&a).exists());
    // 作品でない物は何も書かずに断る
    let before = files_in(&t.d.lib);
    let p = mio::in_put(&t.io, "x.pdf", b"%PDF-1.7 hello", false).unwrap();
    assert_eq!(mio::in_import(&t.d, &t.io, &p, "A", "x").unwrap_err().0, mio::UNSUPPORTED_KIND);
    let png = mio::in_put(&t.io, "x.png", b"\x89PNG\r\n\x1a\n0000", false).unwrap();
    assert_eq!(mio::in_import(&t.d, &t.io, &png, "A", "x").unwrap_err().0, mio::UNSUPPORTED_KIND);
    assert_eq!(files_in(&t.d.lib), before);
    // 一時ファイル（.import.tmp）が残らない
    assert!(files_in(&t.d.lib).iter().all(|f| !f.contains(".import.tmp")));
}

#[test]
fn import_kwz_goes_into_index_and_unplace_removes() {
    let t = T::new("kwz");
    t.album("A");
    let k = mio::in_put(&t.io, "", KWZ, false).unwrap();
    let r = mio::in_import(&t.d, &t.io, &k, "A", "note").unwrap();
    assert_eq!(r.placed[0].name, "note.kwz");
    let idx = load_index(&t.d.lib).unwrap();
    assert_eq!(idx.items.len(), 1);
    assert_eq!((idx.items[0].rel_path.as_str(), idx.items[0].hash.as_str()), ("A/note.kwz", sha(KWZ).as_str()));
    let p = mio::in_put(&t.io, "abc.ppm", PPM, false).unwrap();
    let r2 = mio::in_import(&t.d, &t.io, &p, "A", "note").unwrap();
    assert_eq!(r2.placed[0].name, "abc.ppm");
    mio::unplace(&t.d, &r2.placed);
    assert_eq!(load_index(&t.d.lib).unwrap().items.len(), 1);
    assert!(!t.d.lib.join("A/abc.ppm").exists());
}

#[test]
fn received_items_are_taken_once() {
    let t = T::new("recv");
    let a = mio::in_put(&t.io, "a.kwz", KWZ, true).unwrap();
    let _picked = mio::in_put(&t.io, "b.kwz", KWZ, false).unwrap();
    let first = mio::in_take_received(&t.io, SESSION).unwrap();
    assert_eq!(first.iter().map(|x| x.tag.clone()).collect::<Vec<_>>(), vec![a.clone()]);
    assert_eq!(first[0].name, "a.kwz");
    // 2 回目（Activity の作り直し・開き直し）は空
    assert!(mio::in_take_received(&t.io, SESSION).unwrap().is_empty());
}

// ---------------- zip の取り込み ----------------

#[test]
fn zip_import_albums_and_skips() {
    let t = T::new("zip");
    t.album("選んだ");
    let z = zip_of(&[
        ("旅/一.memoanima", &pv6("1"), true, 0x0800, 0),
        ("旅/深い/二.memoanima", &pv6("2"), false, 0x0800, 0),
        ("直.kwz", KWZ, false, 0x0800, 0),
        ("旅/中.zip", &plain(&[("x.kwz", KWZ)]), false, 0x0800, 0),
        ("旅/絵.png", b"\x89PNG\r\n\x1a\n0", false, 0x0800, 0),
        ("旅/", b"", false, 0x0800, 0),
    ]);
    let tag = mio::in_put(&t.io, "all.zip", &z, false).unwrap();
    let r = mio::in_import(&t.d, &t.io, &tag, "選んだ", "取り込んだ作品").unwrap();
    assert_eq!(zipio::placed_names(&r.placed), vec!["旅/一.memoanima", "旅/二.memoanima", "選んだ/直.kwz"]);
    assert_eq!(r.skipped, 2);
    assert_eq!(r.albums_created, vec!["旅"]);
    assert_eq!(sha(&fs::read(t.d.lib.join("旅/一.memoanima")).unwrap()), sha(&pv6("1")));
}

#[test]
fn zip_import_refuses_unsafe_and_leaves_nothing() {
    let bad: Vec<(&str, Vec<u8>)> = vec![
        ("dotdot", zip_of(&[("ok.kwz", KWZ, false, 0x0800, 0), ("../x.kwz", KWZ, false, 0x0800, 0)])),
        ("absolute", zip_of(&[("/x.kwz", KWZ, false, 0x0800, 0)])),
        ("drive", zip_of(&[("C:x.kwz", KWZ, false, 0x0800, 0)])),
        ("backslash", zip_of(&[("a\\..\\x.kwz", KWZ, false, 0x0800, 0)])),
        ("link", zip_of(&[("a.kwz", KWZ, false, 0x0800, 0o120777u32 << 16)])),
        ("encrypted", zip_of(&[("a.kwz", KWZ, false, 0x0801, 0)])),
    ];
    for (why, z) in bad {
        let t = T::new("unsafe");
        t.album("A");
        let tag = mio::in_put(&t.io, "z.zip", &z, false).unwrap();
        let before = files_in(&t.d.lib);
        assert_eq!(mio::in_import(&t.d, &t.io, &tag, "A", "x").unwrap_err().0, zipio::ZIP_UNSAFE, "{why}");
        assert_eq!(files_in(&t.d.lib), before, "{why}");
    }
}

#[test]
fn zip_import_rolls_back_everything_on_failure() {
    let t = T::new("rollback");
    t.album("A");
    let z = zip_of(&[("新/一.memoanima", &pv6("1"), false, 0x0800, 0), ("新/二.kwz", KWZ, false, 0x0800, 0), ("新/三.memoanima", &pv6("3"), false, 0x0800, 0)]);
    let tag = mio::in_put(&t.io, "z.zip", &z, false).unwrap();
    let before = files_in(&t.d.lib);
    let zp = t.io.inbox().join(&tag).join("data");
    let r = zipio::import_zip_with(&t.d, &zp, "A", "x", &t.io.inbox().join(&tag), Some(2));
    assert!(r.is_err());
    // 写した 2 件・作ったアルバム「新」・索引の行が全部戻る
    assert_eq!(files_in(&t.d.lib).into_iter().filter(|f| !f.ends_with("animemo-library.json")).collect::<Vec<_>>(), before);
    assert!(!t.d.lib.join("新").exists());
    assert!(load_index(&t.d.lib).unwrap().items.is_empty());
    // 対照: 失敗させなければ 3 件入る
    let ok = zipio::import_zip(&t.d, &zp, "A", "x", &t.io.inbox().join(&tag)).unwrap();
    assert_eq!(ok.placed.len(), 3);
}

#[test]
fn zip_import_refuses_too_many_entries() {
    let t = T::new("many");
    t.album("A");
    // 100,001 件（中身は空の .txt）
    let mut w = ZipWriter::new(Cursor::new(Vec::new()));
    let c = AtomicBool::new(false);
    let p = AtomicU64::new(0);
    for i in 0..100_001u32 {
        w.add_file(&format!("f{i}.txt"), &mut Cursor::new(Vec::<u8>::new()), 0, 0, &c, &p).unwrap();
    }
    let z = w.finish().unwrap().into_inner();
    let tag = mio::in_put(&t.io, "z.zip", &z, false).unwrap();
    assert_eq!(mio::in_import(&t.d, &t.io, &tag, "A", "x").unwrap_err().0, zipio::ZIP_UNSAFE);
}

#[test]
fn zip_reads_utf8_and_non_utf8_names() {
    // 印の無い Shift_JIS の名前（読めない）は fallback ＋番号
    let mut z = zip_of(&[("XX.kwz", KWZ, false, 0, 0)]);
    let pos = z.windows(6).position(|w| w == b"XX.kwz").unwrap();
    z[pos] = 0x82;
    z[pos + 1] = 0xa0; // 「あ」の Shift_JIS（UTF-8 として読めない）
    let pos2 = z.windows(6).rposition(|w| w == b"XX.kwz").unwrap();
    z[pos2] = 0x82;
    z[pos2 + 1] = 0xa0;
    let t = T::new("names");
    t.album("A");
    let tag = mio::in_put(&t.io, "z.zip", &z, false).unwrap();
    let r = mio::in_import(&t.d, &t.io, &tag, "A", "取り込んだ作品").unwrap();
    assert_eq!(r.placed[0].name, "取り込んだ作品 1.kwz");
}

// ---------------- 全部書き出す ----------------

fn job() -> Arc<ExportAllJob> {
    Arc::new(ExportAllJob::default())
}

#[test]
fn export_all_round_trip_only_albums_and_works() {
    let t = T::new("all");
    let a = t.album("アルバム");
    let b = t.album("空");
    let _ = b;
    fs::write(a.join("が.memoanima"), pv6("1")).unwrap(); // 濁点（NFC で入る）
    fs::write(a.join("が.memoanima.png"), b"thumb").unwrap();
    fs::write(a.join("が.memoanima.bak"), b"bak").unwrap();
    fs::write(a.join("n.kwz"), KWZ).unwrap();
    fs::write(a.join("旧.animemo"), pv5()).unwrap();
    fs::write(t.d.lib.join("animemo-library.json"), b"{}").unwrap();
    fs::create_dir_all(t.d.lib.join(".animemo/thumbs")).unwrap();
    fs::write(t.d.lib.join(".animemo/thumbs/x.png"), b"t").unwrap();
    let j = job();
    let tag = zipio::export_all(&t.d, &t.io, "全作品", &j).unwrap();
    let (p, n) = mio::out_finished(&t.io, &tag).unwrap();
    assert_eq!(n, "全作品.zip");
    let mut f = fs::File::open(&p).unwrap();
    let es = zipio::read_directory(&mut f).unwrap();
    let names: Vec<String> = es.iter().map(|e| zipio::entry_name(e).unwrap()).collect();
    assert_eq!(names, vec!["アルバム/", "空/", "アルバム/n.kwz", "アルバム/が.memoanima", "アルバム/旧.animemo"]);
    assert!(es.iter().all(|e| e.utf8_flag && e.method == 0));
    // 取り出すとライブラリのものと SHA-256 で同じ（zip の取り込みで戻す）
    let t2 = T::new("all2");
    t2.album("選んだ");
    let tag2 = mio::in_put(&t2.io, "z.zip", &fs::read(&p).unwrap(), false).unwrap();
    let r = mio::in_import(&t2.d, &t2.io, &tag2, "選んだ", "x").unwrap();
    assert_eq!(r.placed.len(), 3);
    for name in ["アルバム/が.memoanima", "アルバム/n.kwz", "アルバム/旧.animemo"] {
        assert_eq!(sha(&fs::read(t2.d.lib.join(name)).unwrap()), sha(&fs::read(t.d.lib.join(name)).unwrap()), "{name}");
    }
    assert_eq!(j.done.load(Ordering::SeqCst), 3);
}

#[test]
fn export_all_cancel_leaves_nothing() {
    let t = T::new("cancel");
    let a = t.album("A");
    fs::write(a.join("x.memoanima"), pv6("1")).unwrap();
    let j = job();
    j.cancel.store(true, Ordering::SeqCst);
    assert_eq!(zipio::export_all(&t.d, &t.io, "z", &j).unwrap_err().0, zipio::CANCELLED);
    assert!(files_in(&t.io.out()).is_empty());
}

#[test]
fn zip64_when_many_entries() {
    // 70,000 件（REQ IO20）。ZIP64 の終わりの記録が付き、こちらの読み手で全部読める（Python の zipfile は v229_smoke [D] が見る）
    let mut w = ZipWriter::new(Cursor::new(Vec::new()));
    let c = AtomicBool::new(false);
    let p = AtomicU64::new(0);
    for i in 0..70_000u32 {
        let body = format!("{i}");
        w.add_file(&format!("a/{i}.kwz"), &mut Cursor::new(body.into_bytes()), 5, 0, &c, &p).unwrap();
    }
    let z = w.finish().unwrap().into_inner();
    assert!(z.windows(4).any(|x| x == b"PK\x06\x06") && z.windows(4).any(|x| x == b"PK\x06\x07"));
    let es = zipio::read_directory(&mut Cursor::new(&z)).unwrap();
    assert_eq!(es.len(), 70_000);
    assert_eq!(zipio::entry_name(&es[69_999]).unwrap(), "a/69999.kwz");
    // 少ない件数では付けない
    let mut w2 = ZipWriter::new(Cursor::new(Vec::new()));
    w2.add_file("a.kwz", &mut Cursor::new(b"x".to_vec()), 1, 0, &c, &p).unwrap();
    let z2 = w2.finish().unwrap().into_inner();
    assert!(!z2.windows(4).any(|x| x == b"PK\x06\x06"));
}

#[test]
fn dos_time_known_values() {
    // 2026-11-17 12:34:56（UTC）
    let (t, d) = zipio::dos_time(1_794_918_896);
    assert_eq!((d >> 9) + 1980, 2026);
    assert_eq!(((d >> 5) & 0xf, d & 0x1f), (11, 17));
    assert_eq!((t >> 11, (t >> 5) & 0x3f, (t & 0x1f) * 2), (12, 34, 56));
    assert_eq!(zipio::dos_time(0), (0, (1 << 5) | 1));
}

// ---------------- D-18 ----------------

#[test]
fn heal_index_only_when_ready() {
    let t = T::new("heal");
    let a = t.album("A");
    fs::write(a.join("n.kwz"), KWZ).unwrap();
    // 印が無い＝拾わない
    assert!(!mio::heal_missing_index(&t.d).unwrap());
    assert!(!t.d.lib.join("animemo-library.json").exists());
    t.ready();
    assert!(mio::heal_missing_index(&t.d).unwrap());
    let notes = mio::library_notes(&t.d).unwrap();
    assert_eq!(notes.iter().map(|n| format!("{}/{}", n.album, n.name)).collect::<Vec<_>>(), vec!["A/n.kwz"]);
    // 索引があればもう拾わない
    assert!(!mio::heal_missing_index(&t.d).unwrap());
}

// ---------------- D-2: 外の読み手（Python の zipfile・Windows の展開）に渡す見本を書く（v229_smoke [D] が呼ぶ） ----------------

/// ★`V229_ZIP_OUT` に置き場を渡したときだけ動く（ふだんの cargo test では何もしない）。全部書き出すの zip を 2 つ書く:
/// `all_ja.zip`（日本語・濁点・NFD で置いた名前のアルバムと作品＝取り出すと NFC）と `many70k.zip`（70,000 件＝ZIP64）。
/// 取り出したときに比べる SHA-256 の表（`expect.tsv`＝zip の中の名前 → SHA-256）も書く。zip の取り込み（往復）もここで回す
#[test]
fn write_zip_samples_for_outside_readers() {
    let Ok(out) = std::env::var("V229_ZIP_OUT") else { return };
    let out = PathBuf::from(out);
    fs::create_dir_all(&out).unwrap();
    // 1) 日本語の名前（アルバム 2・作品 4。濁点の入った名前は NFD で置く＝zip の中は NFC になる）
    let t = T::new("ja");
    let a = t.album("旅の絵");
    let b = t.album("ｶﾀｶﾅとＡＢＣ");
    let nfd_ga = "\u{304B}\u{3099}"; // か＋濁点（NFD の「が」）
    let files: Vec<(PathBuf, String, Vec<u8>)> = vec![
        (a.join(format!("{nfd_ga}っこう.memoanima")), "旅の絵/がっこう.memoanima".into(), pv6("ja1")),
        (a.join("夜 と 朝 (2).memoanima"), "旅の絵/夜 と 朝 (2).memoanima".into(), pv6("ja2")),
        (b.join("ノート.kwz"), "ｶﾀｶﾅとＡＢＣ/ノート.kwz".into(), KWZ.to_vec()),
        (b.join("古い作品.animemo"), "ｶﾀｶﾅとＡＢＣ/古い作品.animemo".into(), pv5()),
    ];
    let mut expect = String::new();
    for (p, zname, bytes) in &files {
        fs::write(p, bytes).unwrap();
        expect.push_str(&format!("{zname}\t{}\n", sha(bytes)));
    }
    let tag = zipio::export_all(&t.d, &t.io, "メモアニマ_全作品_2026-11-17", &job()).unwrap();
    let (p, _) = mio::out_finished(&t.io, &tag).unwrap();
    fs::copy(&p, out.join("all_ja.zip")).unwrap();
    fs::write(out.join("expect.tsv"), expect).unwrap();
    // 2) 70,000 件（書き出しの書き手で・ZIP64）。取り込みでも全部読める（作品でない .txt は読まずに飛ばす＝飛ばした数が 70,000）
    let t2 = T::new("70k");
    let big = t2.album("多い");
    for i in 0..70_000u32 {
        fs::write(big.join(format!("{i:05}.kwz")), format!("KFH\x14{i}")).unwrap();
    }
    let tag2 = zipio::export_all(&t2.d, &t2.io, "many", &job()).unwrap();
    let (p2, _) = mio::out_finished(&t2.io, &tag2).unwrap();
    fs::copy(&p2, out.join("many70k.zip")).unwrap();
    let es = zipio::read_directory(&mut fs::File::open(&p2).unwrap()).unwrap();
    assert_eq!(es.len(), 70_001); // フォルダ 1 ＋ 作品 70,000
    // 取り込み（往復）: 空のライブラリへ。70,000 件が「多い」アルバムに入る
    let t3 = T::new("70k-in");
    t3.album("選んだ");
    let tag3 = mio::in_put(&t3.io, "many.zip", &fs::read(&p2).unwrap(), false).unwrap();
    let r = mio::in_import(&t3.d, &t3.io, &tag3, "選んだ", "x").unwrap();
    assert_eq!(r.placed.len(), 70_000);
    assert_eq!(fs::read_dir(t3.d.lib.join("多い")).unwrap().count(), 70_000);
    fs::write(out.join("import70k.txt"), format!("placed={} skipped={}\n", r.placed.len(), r.skipped)).unwrap();
}

#[test]
fn zip_import_same_names_get_paren_numbers_with_cache() {
    // 名前の覚え（NameCache）でも、保存と同じ決まり（「名前 (2)」・大小と NFC を無視・控えがあれば使われている）
    let t = T::new("zipnames");
    let a = t.album("旅");
    fs::write(a.join("一.memoanima.bak"), b"bak").unwrap(); // 控えだけがある名前も使われている
    let z = zip_of(&[("旅/一.memoanima", &pv6("1"), false, 0x0800, 0), ("旅/一.memoanima", &pv6("2"), false, 0x0800, 0), ("旅/N.kwz", KWZ, false, 0x0800, 0), ("旅/n.KWZ", KWZ, false, 0x0800, 0)]);
    let tag = mio::in_put(&t.io, "z.zip", &z, false).unwrap();
    let r = mio::in_import(&t.d, &t.io, &tag, "旅", "x").unwrap();
    assert_eq!(zipio::placed_names(&r.placed), vec!["旅/一 (2).memoanima", "旅/一 (3).memoanima", "旅/N.kwz", "旅/n (2).kwz"]);
}

/// リンク（Windows はジャンクション・ほかはシンボリックリンク）を作る。作れなければ false
fn make_link(target: &Path, link: &Path) -> bool {
    #[cfg(windows)]
    {
        // ジャンクション（シンボリックリンクは開発者モードが無いと作れない。ジャンクションは要らない）
        let ps = format!("New-Item -ItemType Junction -Path '{}' -Target '{}' | Out-Null", link.display(), target.display());
        std::process::Command::new("powershell").args(["-NoProfile", "-NonInteractive", "-Command", &ps]).stdin(std::process::Stdio::null()).output().map(|o| o.status.success()).unwrap_or(false) && link.exists()
    }
    #[cfg(unix)]
    {
        std::os::unix::fs::symlink(target, link).is_ok()
    }
}

#[test]
fn parent_link_is_refused_and_never_followed() {
    // ★独立レビューの指摘（止める）: memoanima-io・out・in がリンクのとき、リンクの先の名札の形のフォルダを消さない・書かない
    let t = T::new("plink");
    let outside = t.base.join("outside");
    let victim = outside.join("0123456789abcdef");
    fs::create_dir_all(&victim).unwrap();
    fs::write(victim.join("data.part"), b"keep me").unwrap();
    fs::create_dir_all(&t.io.root).unwrap();
    if !make_link(&outside, &t.io.out()) {
        eprintln!("リンクを作れない環境（飛ばす）");
        return;
    }
    // 片付け（起動）・やめる・書く・始める・終える、どれもリンクの先に触らない
    mio::cleanup(&t.io, true, SystemTime::now() + Duration::from_secs(48 * 3600)).unwrap();
    assert_eq!(mio::out_abort(&t.io, "0123456789abcdef").unwrap_err().0, code::OUTSIDE);
    assert_eq!(mio::out_write(&t.io, "0123456789abcdef", 0, b"x").unwrap_err().0, code::OUTSIDE);
    assert_eq!(mio::out_begin(&t.io, "mp4").unwrap_err().0, code::OUTSIDE);
    assert_eq!(fs::read(victim.join("data.part")).unwrap(), b"keep me");
    // in がリンクでも同じ
    let t2 = T::new("plink2");
    let outside2 = t2.base.join("outside");
    let v2 = outside2.join("0123456789abcdef");
    fs::create_dir_all(&v2).unwrap();
    fs::write(v2.join("data"), b"keep").unwrap();
    fs::write(v2.join("recv"), b"").unwrap();
    fs::create_dir_all(&t2.io.root).unwrap();
    assert!(make_link(&outside2, &t2.io.inbox()));
    mio::cleanup(&t2.io, true, SystemTime::now() + Duration::from_secs(48 * 3600)).unwrap();
    assert_eq!(mio::in_discard(&t2.io, "0123456789abcdef").unwrap_err().0, code::OUTSIDE);
    assert_eq!(mio::in_take_received(&t2.io, SESSION).unwrap_err().0, code::OUTSIDE);
    assert!(v2.join("data").exists() && v2.join("recv").exists());
}

// ---------------- 独立レビュー（V229 部F）で緑だった書き換えを捕まえる試し ----------------

/// 目録の大きさだけを決めた zip（中身は deflate か無圧縮。`csize`・`usize` を目録とローカルの頭に書く値で上書きできる）
fn zip_with_sizes(name: &str, data: &[u8], deflate: bool, usize_override: Option<u32>, zip64: bool) -> Vec<u8> {
    let body = if deflate {
        let mut e = flate2::write::DeflateEncoder::new(Vec::new(), flate2::Compression::default());
        e.write_all(data).unwrap();
        e.finish().unwrap()
    } else {
        data.to_vec()
    };
    let crc = zipio::crc32_update(0, data);
    let us = usize_override.unwrap_or(data.len() as u32);
    let method: u16 = if deflate { 8 } else { 0 };
    let mut out = Vec::new();
    out.extend_from_slice(b"PK\x03\x04");
    out.extend_from_slice(&45u16.to_le_bytes());
    out.extend_from_slice(&0x0800u16.to_le_bytes());
    out.extend_from_slice(&method.to_le_bytes());
    out.extend_from_slice(&[0, 0, 0x21, 0]);
    out.extend_from_slice(&crc.to_le_bytes());
    out.extend_from_slice(&(body.len() as u32).to_le_bytes());
    out.extend_from_slice(&us.to_le_bytes());
    out.extend_from_slice(&(name.len() as u16).to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(name.as_bytes());
    out.extend_from_slice(&body);
    let cd_off = out.len() as u32;
    let mut cd = Vec::new();
    cd.extend_from_slice(b"PK\x01\x02");
    cd.extend_from_slice(&((3u16 << 8) | 45).to_le_bytes());
    cd.extend_from_slice(&45u16.to_le_bytes());
    cd.extend_from_slice(&0x0800u16.to_le_bytes());
    cd.extend_from_slice(&method.to_le_bytes());
    cd.extend_from_slice(&[0, 0, 0x21, 0]);
    cd.extend_from_slice(&crc.to_le_bytes());
    let extra: Vec<u8> = if zip64 {
        // ZIP64 の欄は「展開の大きさ・圧縮の大きさ」の順（APPNOTE 4.5.3）
        let mut x = Vec::new();
        x.extend_from_slice(&1u16.to_le_bytes());
        x.extend_from_slice(&16u16.to_le_bytes());
        x.extend_from_slice(&(us as u64).to_le_bytes());
        x.extend_from_slice(&(body.len() as u64).to_le_bytes());
        x
    } else {
        Vec::new()
    };
    cd.extend_from_slice(&(if zip64 { 0xFFFF_FFFFu32 } else { body.len() as u32 }).to_le_bytes());
    cd.extend_from_slice(&(if zip64 { 0xFFFF_FFFFu32 } else { us }).to_le_bytes());
    cd.extend_from_slice(&(name.len() as u16).to_le_bytes());
    cd.extend_from_slice(&(extra.len() as u16).to_le_bytes());
    cd.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
    cd.extend_from_slice(&0u32.to_le_bytes());
    cd.extend_from_slice(name.as_bytes());
    cd.extend_from_slice(&extra);
    out.extend_from_slice(&cd);
    out.extend_from_slice(b"PK\x05\x06\0\0\0\0\x01\0\x01\0");
    out.extend_from_slice(&(cd.len() as u32).to_le_bytes());
    out.extend_from_slice(&cd_off.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

#[test]
fn zip_entry_inflating_past_declared_size_is_refused() {
    // M2: 目録が小さく申告した中身（爆弾の形）は、申告を超えた所で止めて何も入れない
    let t = T::new("bomb");
    t.album("A");
    let big = vec![b'K'; 200_000];
    let mut data = KWZ.to_vec();
    data.extend_from_slice(&big);
    let z = zip_with_sizes("A/x.kwz", &data, true, Some(10), false);
    let before = files_in(&t.d.lib);
    let tag = mio::in_put(&t.io, "z.zip", &z, false).unwrap();
    assert_eq!(mio::in_import(&t.d, &t.io, &tag, "A", "x").unwrap_err().0, zipio::ZIP_UNSAFE);
    assert_eq!(files_in(&t.d.lib), before);
    // 一時の展開のファイルも残らない
    assert!(files_in(&t.io.inbox()).iter().all(|f| !f.contains("/x/")));
}

#[test]
fn zip_import_checks_free_space_before_reading() {
    // M3: 中身の合計（申告）が空きを超える zip は、読む前に no-space（展開して書き始めない）
    let t = T::new("space");
    t.album("A");
    // 1 件 500MiB の申告を 99,999 件（約 48PB）。中身は無い（読む前に断るので要らない）
    let mut cd = Vec::new();
    let n = 99_999u32;
    for i in 0..n {
        let name = format!("A/{i}.kwz");
        cd.extend_from_slice(b"PK\x01\x02");
        cd.extend_from_slice(&((3u16 << 8) | 20).to_le_bytes());
        cd.extend_from_slice(&20u16.to_le_bytes());
        cd.extend_from_slice(&0x0800u16.to_le_bytes());
        cd.extend_from_slice(&0u16.to_le_bytes());
        cd.extend_from_slice(&[0, 0, 0x21, 0]);
        cd.extend_from_slice(&0u32.to_le_bytes());
        cd.extend_from_slice(&(500u32 << 20).to_le_bytes());
        cd.extend_from_slice(&(500u32 << 20).to_le_bytes());
        cd.extend_from_slice(&(name.len() as u16).to_le_bytes());
        cd.extend_from_slice(&[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
        cd.extend_from_slice(name.as_bytes());
    }
    let mut z = cd.clone();
    z.extend_from_slice(b"PK\x05\x06\0\0\0\0");
    z.extend_from_slice(&(n as u16).to_le_bytes());
    z.extend_from_slice(&(n as u16).to_le_bytes());
    z.extend_from_slice(&(cd.len() as u32).to_le_bytes());
    z.extend_from_slice(&0u32.to_le_bytes());
    z.extend_from_slice(&0u16.to_le_bytes());
    // 件数は 16 ビットに収まらないので ZIP64 の終わりの記録で渡す
    let z64 = {
        // 頭にローカルの頭の形の 30 バイトを置く（中身で zip と見分けられるように）。目録はその後ろ
        let mut w = b"PK\x03\x04".to_vec();
        w.extend_from_slice(&[0u8; 26]);
        let cd_size = cd.len() as u64;
        w.extend_from_slice(&cd);
        let rec_off = w.len() as u64;
        w.extend_from_slice(b"PK\x06\x06");
        w.extend_from_slice(&44u64.to_le_bytes());
        w.extend_from_slice(&45u16.to_le_bytes());
        w.extend_from_slice(&45u16.to_le_bytes());
        w.extend_from_slice(&0u32.to_le_bytes());
        w.extend_from_slice(&0u32.to_le_bytes());
        w.extend_from_slice(&(n as u64).to_le_bytes());
        w.extend_from_slice(&(n as u64).to_le_bytes());
        w.extend_from_slice(&cd_size.to_le_bytes());
        w.extend_from_slice(&30u64.to_le_bytes());
        w.extend_from_slice(b"PK\x06\x07\0\0\0\0");
        w.extend_from_slice(&rec_off.to_le_bytes());
        w.extend_from_slice(&1u32.to_le_bytes());
        w.extend_from_slice(b"PK\x05\x06\0\0\0\0\xff\xff\xff\xff\xff\xff\xff\xff\xff\xff\xff\xff\0\0");
        w
    };
    let _ = z;
    let before = files_in(&t.d.lib);
    let tag = mio::in_put(&t.io, "z.zip", &z64, false).unwrap();
    assert_eq!(mio::in_import(&t.d, &t.io, &tag, "A", "x").unwrap_err().0, code::NO_SPACE);
    assert_eq!(files_in(&t.d.lib), before);
}

#[test]
fn zip64_extra_fields_are_read_in_order() {
    // M4: ZIP64 の追加欄は「展開の大きさ → 圧縮の大きさ」。deflate で 2 つが違う件を正しく読む
    let t = T::new("z64x");
    t.album("A");
    let mut data = KWZ.to_vec();
    data.extend_from_slice(&vec![b'z'; 5000]);
    let z = zip_with_sizes("A/y.kwz", &data, true, None, true);
    let es = zipio::read_directory(&mut Cursor::new(&z)).unwrap();
    assert_eq!(es[0].usize, data.len() as u64);
    assert!(es[0].csize < es[0].usize);
    let tag = mio::in_put(&t.io, "z.zip", &z, false).unwrap();
    let r = mio::in_import(&t.d, &t.io, &tag, "A", "x").unwrap();
    assert_eq!(sha(&fs::read(t.d.lib.join("A/y.kwz")).unwrap()), sha(&data));
    assert_eq!(r.placed.len(), 1);
}

#[test]
fn stale_name_cache_never_overwrites_existing_file() {
    // M6: 名前の覚えが古くても（外で同じ名前が置かれた）、置き換えない置き方で断られ、次の名前へ。既にある作品は 1 バイトも変わらない
    let t = T::new("stale");
    let a = t.album("A");
    let cache = mio::NameCache::load(&a).unwrap();
    fs::write(a.join("同じ.memoanima"), b"ORIGINAL").unwrap(); // 覚えたあとに外で置かれた
    let src = t.base.join("src.bin");
    fs::write(&src, pv6("new")).unwrap();
    let mut c = cache;
    let p = mio::place_file(&t.d, &a, "A", &src, Kind::WorkPv6, "同じ.memoanima", "x", Some(&mut Vec::new()), Some(&mut c)).unwrap();
    assert_eq!(p.name, "同じ (2).memoanima");
    assert_eq!(fs::read(a.join("同じ.memoanima")).unwrap(), b"ORIGINAL");
}

// =====================================================================================
// V231 (M-4・iOS): ネイティブとのつなぎの決まり（ios_io.rs）と、ネイティブが写した物を一時の場所へ置く口（in_put_file・in_put_with）
// =====================================================================================

#[test]
fn v231_take_json_copies_into_inbox_and_returns_tags_only() {
    let t = T::new("v231take");
    let src_dir = t.base.join("pick");
    fs::create_dir_all(&src_dir).unwrap();
    let a = src_dir.join("0");
    fs::write(&a, b"PARA0123456789").unwrap();
    let json = serde_json::json!([{ "path": a.to_string_lossy(), "name": "見本.ppm" }, { "path": src_dir.join("nai").to_string_lossy(), "name": "x" }]).to_string();
    let out = super::ios_io::take_json(&t.io, &json, false);
    let items: Vec<mio::InItem> = serde_json::from_str(&out).unwrap();
    assert_eq!(items.len(), 1, "読めない物は入れない");
    assert_eq!(items[0].name, "見本.ppm");
    assert_eq!(items[0].size, 14);
    assert!(!out.contains(&*src_dir.to_string_lossy()), "パスを返さない");
    assert_eq!(fs::read(t.io.inbox().join(&items[0].tag).join("data")).unwrap(), b"PARA0123456789");
    // 選んだ物は受け取りではない（受け取りの一覧に出ない）・元は消さない（呼んだ側が消す）
    assert!(mio::in_take_received(&t.io, SESSION).unwrap().is_empty());
    assert!(a.exists());
    // 壊れた JSON は空
    assert_eq!(super::ios_io::take_json(&t.io, "{", false), "[]");
}

#[test]
fn v231_in_put_file_received_once_and_gate() {
    let t = T::new("v231recv");
    let f = t.base.join("opened.tmp");
    fs::write(&f, b"KFH\x14abc").unwrap();
    let it = mio::in_put_file(&t.io, "a.kwz", &f, true).unwrap();
    let r1 = mio::in_take_received(&t.io, SESSION).unwrap();
    let r2 = mio::in_take_received(&t.io, SESSION).unwrap();
    assert_eq!(r1.len(), 1);
    assert_eq!(r1[0].tag, it.tag);
    assert!(r2.is_empty(), "1 回の受け取りは 1 回だけ");
    // 門番（512MiB を超える）は写さない・名札のフォルダを残さない
    let big = t.base.join("big.tmp");
    let fh = fs::File::create(&big).unwrap();
    fh.set_len(mio::WORK_MAX + 1).unwrap();
    drop(fh);
    let before = fs::read_dir(t.io.inbox()).unwrap().count();
    assert_eq!(mio::in_put_file(&t.io, "big", &big, true).unwrap_err().0, code::TOO_LARGE);
    assert_eq!(fs::read_dir(t.io.inbox()).unwrap().count(), before);
    // 途中で失敗したら名札のフォルダごと消す
    assert!(mio::in_put_with(&t.io, "x", false, |_| Err(super::Refusal(code::UNSUPPORTED))).is_err());
    assert_eq!(fs::read_dir(t.io.inbox()).unwrap().count(), before);
}

#[test]
fn v231_opened_dedup_and_asc_and_pcm_part() {
    let d = super::ios_io::OpenedDedup::new();
    let t0 = std::time::Instant::now();
    assert!(d.first("file:///a", t0));
    assert!(!d.first("file:///a", t0 + Duration::from_secs(1)), "同じ URL が 5 秒の中で 2 回来たら 2 回目は捨てる");
    assert!(d.first("file:///b", t0 + Duration::from_secs(1)));
    assert!(d.first("file:///a", t0 + Duration::from_secs(6)));
    // AAC-LC の頭の情報（48kHz・2ch＝0x11 0x90／44.1kHz・1ch＝0x12 0x08）
    assert_eq!(super::ios_io::aac_lc_asc(48000, 2), Some([0x11, 0x90]));
    assert_eq!(super::ios_io::aac_lc_asc(44100, 1), Some([0x12, 0x08]));
    assert_eq!(super::ios_io::aac_lc_asc(12345, 2), None);
    assert_eq!(super::ios_io::aac_lc_asc(48000, 3), None);
    // PCM の書きかけは ext が pcm のものだけ
    let t = T::new("v231pcm");
    let tag = mio::out_begin(&t.io, "pcm").unwrap();
    mio::out_write(&t.io, &tag, 0, &[1, 2, 3, 4]).unwrap();
    assert_eq!(fs::read(mio::out_pcm_part(&t.io, &tag).unwrap()).unwrap(), vec![1, 2, 3, 4]);
    let mp4 = mio::out_begin(&t.io, "mp4").unwrap();
    assert_eq!(mio::out_pcm_part(&t.io, &mp4).unwrap_err().0, code::BAD_REQUEST);
}

#[test]
fn v231_os_inbox_copy_only_inside_documents_inbox() {
    use super::ios_io::is_os_inbox_copy;
    let docs = Path::new("/app/Documents");
    assert!(is_os_inbox_copy(Path::new("/app/Documents/Inbox/a.memoanima"), docs));
    assert!(!is_os_inbox_copy(Path::new("/app/Documents/Inbox"), docs), "Inbox そのものは消さない");
    assert!(!is_os_inbox_copy(Path::new("/app/Documents/アルバム/a.memoanima"), docs), "ライブラリの作品は消さない");
    assert!(!is_os_inbox_copy(Path::new("/app/Documents/Inbox/../x.memoanima"), docs));
    assert!(!is_os_inbox_copy(Path::new("/other/Inbox/a"), docs), "ほかのアプリの物は消さない");
}

// =====================================================================================
// V232 部A（V231 の部B のレビューの指摘）: 写している途中の門番・書きかけを残さない・Inbox の写しはリンクを辿らずに確かめる・
// 受け取りに失敗した URL は 2 回目を捨てない
// =====================================================================================

#[test]
fn v232_copy_bounded_stops_while_copying() {
    let t = T::new("v232cb");
    fs::create_dir_all(&t.base).unwrap();
    let src = t.base.join("src.bin");
    fs::write(&src, vec![7u8; 100]).unwrap();
    let dst = t.base.join("dst.bin");
    // 門番より大きい: 写している途中で止めて、書きかけを消す（大きさを先に読めない受け取りでも同じ）
    assert_eq!(mio::copy_bounded(&src, &dst, 50).unwrap_err().0, code::TOO_LARGE);
    assert!(!dst.exists(), "書きかけを残さない");
    // ちょうど門番まで: 写す
    assert_eq!(mio::copy_bounded(&src, &dst, 100).unwrap(), 100);
    assert_eq!(fs::read(&dst).unwrap(), vec![7u8; 100]);
    assert!(src.exists(), "元は消さない");
}

#[test]
fn v232_in_put_with_partial_fill_leaves_nothing() {
    let t = T::new("v232fill");
    fs::create_dir_all(t.io.inbox()).unwrap();
    let before = fs::read_dir(t.io.inbox()).unwrap().count();
    // 中身を途中まで書いてから失敗した: 名札のフォルダも受け取りの印も残さない（書きかけを書き終えた物として扱わない）
    let r = mio::in_put_with(&t.io, "x.kwz", true, |tmp| {
        fs::write(tmp, b"KFH\x14half").unwrap();
        Err(super::Refusal(code::NO_SPACE))
    });
    assert_eq!(r.unwrap_err().0, code::NO_SPACE);
    assert_eq!(fs::read_dir(t.io.inbox()).unwrap().count(), before);
    assert!(mio::in_take_received(&t.io, SESSION).unwrap().is_empty());
}

#[test]
fn v232_os_inbox_copy_checks_the_disk() {
    use super::ios_io::is_os_inbox_copy_on_disk;
    let t = T::new("v232inbox");
    let docs = t.base.join("Documents");
    let inbox = docs.join("Inbox");
    fs::create_dir_all(&inbox).unwrap();
    let a = inbox.join("a.memoanima");
    fs::write(&a, b"x").unwrap();
    assert!(is_os_inbox_copy_on_disk(&a, &docs), "OS の写しは消してよい");
    assert!(!is_os_inbox_copy_on_disk(&inbox, &docs), "Inbox そのものは消さない");
    assert!(!is_os_inbox_copy_on_disk(&inbox.join("nai"), &docs), "無いものは消さない");
    // Inbox の下のフォルダがほかの場所を指すリンク: その先の物（元のファイル）を消さない
    let outside = t.base.join("outside");
    fs::create_dir_all(&outside).unwrap();
    fs::write(outside.join("orig.kwz"), b"o").unwrap();
    let link = inbox.join("link");
    #[cfg(unix)]
    let made = std::os::unix::fs::symlink(&outside, &link).is_ok();
    #[cfg(windows)]
    let made = {
            let o = std::process::Command::new("cmd").arg("/C").arg("mklink").arg("/J").arg(&link).arg(&outside).output();
            match o {
                Ok(o) if o.status.success() => true,
                Ok(o) => {
                    eprintln!("mklink: {} {}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr));
                    false
                }
                Err(e) => {
                    eprintln!("mklink: {e}");
                    false
                }
            }
        };
    if !made {
        // Windows で印の無いプロセスはリンクを作れないことがある（V230 の [R] と同じ事情）。この節は Mac の cargo test で見る
        eprintln!("V232: リンクを作れない＝親がリンクの節は Mac で見る");
        return;
    }
    assert!(!is_os_inbox_copy_on_disk(&link.join("orig.kwz"), &docs), "親がリンクなら消さない");
    #[cfg(unix)]
    {
        let fl = inbox.join("fl.kwz");
        std::os::unix::fs::symlink(outside.join("orig.kwz"), &fl).unwrap();
        assert!(!is_os_inbox_copy_on_disk(&fl, &docs), "ファイルそのものがリンクなら消さない");
    }
    let _ = fs::remove_dir(&link);
    assert!(outside.join("orig.kwz").exists());
}

#[test]
fn v232_opened_dedup_forget_after_failure() {
    let d = super::ios_io::OpenedDedup::new();
    let t0 = std::time::Instant::now();
    assert!(d.first("file:///a", t0));
    // 写せなかった URL は控えから外す＝同じ受け取りがすぐもう一度来たら、捨てずに写し直す
    d.forget("file:///a");
    assert!(d.first("file:///a", t0 + Duration::from_secs(1)));
}

#[test]
fn v232_receive_one_deletes_inbox_copy_only_after_success() {
    use super::ios_io::receive_one;
    let t = T::new("v232recv1");
    let docs = t.base.join("Documents");
    let inbox = docs.join("Inbox");
    fs::create_dir_all(&inbox).unwrap();
    let a = inbox.join("a.kwz");
    fs::write(&a, b"KFH\x14abc").unwrap();
    // 写せなかった（読めない・門番を超える）: OS の写しは残す・受け取りの印も名札のフォルダも残さない
    assert!(!receive_one(&t.io, "a.kwz", Some(&a), Some(&docs), |_| -1));
    assert!(!receive_one(&t.io, "a.kwz", Some(&a), Some(&docs), |tmp| {
        fs::write(tmp, b"half").unwrap();
        -2
    }));
    assert!(a.exists(), "写せなかったら OS の写しを消さない");
    assert!(mio::in_take_received(&t.io, SESSION).unwrap().is_empty());
    // 写せた: 受け取りの印が 1 つ・OS の写しは消す
    assert!(receive_one(&t.io, "a.kwz", Some(&a), Some(&docs), |tmp| mio::copy_bounded(&a, tmp, mio::WORK_MAX).map(|n| n as i64).unwrap_or(-1)));
    assert!(!a.exists(), "写せたら OS の写しは消す");
    assert_eq!(mio::in_take_received(&t.io, SESSION).unwrap().len(), 1);
    // Inbox の外（元のファイル）は写せても消さない
    let orig = t.base.join("orig.kwz");
    fs::write(&orig, b"KFH\x14abc").unwrap();
    assert!(receive_one(&t.io, "orig.kwz", Some(&orig), Some(&docs), |tmp| mio::copy_bounded(&orig, tmp, mio::WORK_MAX).map(|n| n as i64).unwrap_or(-1)));
    assert!(orig.exists(), "元のファイルは消さない");
}

// =====================================================================================
// V232 (A-157): Shift_JIS の名前（2 バイト目が 0x5C の「表」「ソ」「能」…）の zip を断らない。UTF-8 の名前の \ と NUL は今までどおり断る
// =====================================================================================

#[test]
fn v232_zip_shift_jis_name_with_5c_byte_goes_in_with_number_name() {
    // 「表紙.kwz」を Shift_JIS で（表＝0x95 0x5C・紙＝0x8E 0x86）。UTF-8 の印なし（日本語の Windows のエクスプローラーの zip と同じ）
    let mut z = zip_of(&[("XXXX.kwz", KWZ, false, 0, 0)]);
    for _ in 0..2 {
        let pos = z.windows(8).position(|w| w == b"XXXX.kwz").unwrap();
        z[pos..pos + 4].copy_from_slice(&[0x95, 0x5C, 0x8E, 0x86]);
    }
    assert!(z.windows(4).any(|w| w == [0x95, 0x5C, 0x8E, 0x86]), "名前に 0x5C が入っている");
    let t = T::new("v232sjis");
    t.album("A");
    let tag = mio::in_put(&t.io, "z.zip", &z, false).unwrap();
    let r = mio::in_import(&t.d, &t.io, &tag, "A", "取り込んだ作品").unwrap();
    assert_eq!(zipio::placed_names(&r.placed), vec!["A/取り込んだ作品 1.kwz"], "読めない名前は番号の名前で選んだアルバムへ");
    // フォルダつき（Shift_JIS の「表/紙.kwz」）も同じ: 名前を使わないので外へ出ない
    let mut z2 = zip_of(&[("XX/YY.kwz", KWZ, false, 0, 0)]);
    for _ in 0..2 {
        let pos = z2.windows(9).position(|w| w == b"XX/YY.kwz").unwrap();
        z2[pos..pos + 2].copy_from_slice(&[0x95, 0x5C]);
        z2[pos + 3..pos + 5].copy_from_slice(&[0x8E, 0x86]);
    }
    let tag2 = mio::in_put(&t.io, "z2.zip", &z2, false).unwrap();
    let r2 = mio::in_import(&t.d, &t.io, &tag2, "A", "取り込んだ作品").unwrap();
    assert_eq!(r2.placed.len(), 1);
    assert_eq!(r2.placed[0].album, "A");
}

#[test]
fn v232_zip_utf8_name_with_backslash_or_nul_is_still_refused() {
    for (why, name) in [("backslash", "a\\x.kwz"), ("nul", "a\0x.kwz"), ("dotdot", "../x.kwz"), ("absolute", "/x.kwz"), ("drive", "C:x.kwz")] {
        for flags in [0x0800u16, 0] {
            let t = T::new("v232u8");
            t.album("A");
            let tag = mio::in_put(&t.io, "z.zip", &zip_of(&[(name, KWZ, false, flags, 0)]), false).unwrap();
            let before = files_in(&t.d.lib);
            assert_eq!(mio::in_import(&t.d, &t.io, &tag, "A", "x").unwrap_err().0, zipio::ZIP_UNSAFE, "{why} {flags}");
            assert_eq!(files_in(&t.d.lib), before, "{why}");
        }
    }
    // Shift_JIS の名前でも ../・絶対パス・ドライブ名は断る（2 バイト目に / . : は来ないので、これは名前の外の字）
    let mut z = zip_of(&[("../XX.kwz", KWZ, false, 0, 0)]);
    for _ in 0..2 {
        let pos = z.windows(9).position(|w| w == b"../XX.kwz").unwrap();
        z[pos + 3..pos + 5].copy_from_slice(&[0x95, 0x5C]);
    }
    let t = T::new("v232sjisdd");
    t.album("A");
    let tag = mio::in_put(&t.io, "z.zip", &z, false).unwrap();
    assert_eq!(mio::in_import(&t.d, &t.io, &tag, "A", "x").unwrap_err().0, zipio::ZIP_UNSAFE);
}

// V232 部A（2 回目のレビュー）: Documents/Inbox そのものがリンクなら、何も消さない（リンクの先の元のファイルを消さない）・
// copy_bounded は自分で作れなかった dst を消さない・CRC が合わない中身（長さは同じ）は取り込まない
#[test]
fn v232_inbox_itself_link_is_never_deleted_from() {
    use super::ios_io::is_os_inbox_copy_on_disk;
    let t = T::new("v232inboxlink");
    let docs = t.base.join("Documents");
    fs::create_dir_all(&docs).unwrap();
    let outside = t.base.join("works");
    fs::create_dir_all(&outside).unwrap();
    let orig = outside.join("orig.memoanima");
    fs::write(&orig, b"x").unwrap();
    let inbox = docs.join("Inbox");
    #[cfg(unix)]
    let made = std::os::unix::fs::symlink(&outside, &inbox).is_ok();
    #[cfg(windows)]
    let made = std::process::Command::new("cmd").arg("/C").arg("mklink").arg("/J").arg(&inbox).arg(&outside).output().map(|o| o.status.success()).unwrap_or(false);
    if !made {
        eprintln!("V232: リンクを作れない＝この節は Mac で見る");
        return;
    }
    assert!(!is_os_inbox_copy_on_disk(&inbox.join("orig.memoanima"), &docs), "Inbox そのものがリンクなら消さない");
    let _ = fs::remove_dir(&inbox);
    assert!(orig.exists());
}

#[test]
fn v232_copy_bounded_keeps_existing_dst_and_crc_mismatch_is_refused() {
    let t = T::new("v232cbx");
    fs::create_dir_all(&t.base).unwrap();
    let src = t.base.join("s.bin");
    fs::write(&src, b"abc").unwrap();
    let dst = t.base.join("d.bin");
    fs::write(&dst, b"KEEP").unwrap();
    assert!(mio::copy_bounded(&src, &dst, 100).is_err(), "あるものには書かない");
    assert_eq!(fs::read(&dst).unwrap(), b"KEEP", "自分で作れなかった dst は消さない");
    // CRC: 同じ長さで中身だけ壊した作品の zip は取り込まない（何も入れない）
    let mut z = zip_of(&[("a.kwz", KWZ, false, 0x0800, 0)]);
    let pos = z.windows(KWZ.len()).position(|w| w == KWZ).unwrap();
    z[pos + KWZ.len() - 1] ^= 0xFF;
    t.album("A");
    let tag = mio::in_put(&t.io, "z.zip", &z, false).unwrap();
    let before = files_in(&t.d.lib);
    assert!(mio::in_import(&t.d, &t.io, &tag, "A", "x").is_err(), "CRC が合わない中身は取り込まない");
    assert_eq!(files_in(&t.d.lib), before);
}

#[test]
fn v232_inbox_copy_rule_without_links() {
    // ディスクを読まない決まり（Windows はリンクを作れない＝ここで Inbox そのものがリンクの形も見る）
    use super::ios_io::{inbox_copy_rule, InboxFacts};
    let p = |s: &str| Some(PathBuf::from(s));
    let ok = InboxFacts { file_is_regular: true, inbox_is_real_dir: true, canon_inbox: p("/r/Documents/Inbox"), canon_docs: p("/r/Documents"), canon_parent: p("/r/Documents/Inbox") };
    assert!(inbox_copy_rule(&ok), "OS の写しは消してよい");
    assert!(!inbox_copy_rule(&InboxFacts { inbox_is_real_dir: false, ..ok_clone(&ok) }), "Inbox そのものがリンク（フォルダでない）なら消さない");
    assert!(!inbox_copy_rule(&InboxFacts { canon_inbox: p("/r/works"), canon_parent: p("/r/works"), ..ok_clone(&ok) }), "Inbox の本当の場所が Documents/Inbox でない（リンクで外を指す）なら消さない");
    assert!(!inbox_copy_rule(&InboxFacts { canon_parent: p("/r/works"), ..ok_clone(&ok) }), "親がリンクで外を指すなら消さない");
    assert!(!inbox_copy_rule(&InboxFacts { file_is_regular: false, ..ok_clone(&ok) }), "ファイルそのものがリンクなら消さない");
    assert!(!inbox_copy_rule(&InboxFacts { canon_docs: None, ..ok_clone(&ok) }), "分からなければ消さない");
}
fn ok_clone(f: &super::ios_io::InboxFacts) -> super::ios_io::InboxFacts {
    super::ios_io::InboxFacts { file_is_regular: f.file_is_regular, inbox_is_real_dir: f.inbox_is_real_dir, canon_inbox: f.canon_inbox.clone(), canon_docs: f.canon_docs.clone(), canon_parent: f.canon_parent.clone() }
}

// V234 部B（A-168 の 3）: iOS の選ぶ道の一時の写し（アプリの tmp の memoanima-pick-*）の古いものだけを起動のときに消す。
// 新しいもの・名前の違うもの・リンク（辿らず触らない）は残す。tmp そのものがリンクなら見ない
#[test]
fn v234_cleanup_pick_dirs_removes_only_old_pick_folders() {
    let t = T::new("v234pick");
    let tmp = t.base.join("tmp");
    fs::create_dir_all(&tmp).unwrap();
    let old = tmp.join("memoanima-pick-OLD");
    fs::create_dir_all(&old).unwrap();
    fs::write(old.join("0"), b"x").unwrap();
    let fresh = tmp.join("memoanima-pick-NEW");
    fs::create_dir_all(&fresh).unwrap();
    fs::write(fresh.join("0"), b"y").unwrap();
    let other = tmp.join("something-else");
    fs::create_dir_all(&other).unwrap();
    let keep_outside = t.base.join("outside");
    fs::create_dir_all(&keep_outside).unwrap();
    fs::write(keep_outside.join("orig"), b"z").unwrap();
    // ★V235: リンクは make_link（Windows はジャンクション）で作る＝作れる環境なら Windows でも「リンクは辿らず触らない」を見る
    let linked = make_link(&keep_outside, &tmp.join("memoanima-pick-LINK"));
    // 「今」を 25 時間先にすると、全部が古い。新しい方は「今」をそのままにして見る
    let later = SystemTime::now() + Duration::from_secs(25 * 60 * 60);
    assert_eq!(mio::cleanup_pick_dirs(&tmp, SystemTime::now()), 0, "24 時間より新しいものは消さない");
    assert!(old.exists() && fresh.exists());
    let n = mio::cleanup_pick_dirs(&tmp, later);
    assert_eq!(n, 2, "古い memoanima-pick-* のフォルダ 2 つだけ");
    assert!(!old.exists() && !fresh.exists());
    assert!(other.exists(), "名前の違うものは触らない");
    assert!(keep_outside.join("orig").exists(), "リンクの先は消さない");
    // ★V235: Windows で組めない形だった（unix の symlink を cfg の外で呼んでいた＝cargo test --lib が Windows で組めなかった）。make_link にそろえた
    if linked {
        assert!(fs::symlink_metadata(tmp.join("memoanima-pick-LINK")).is_ok(), "リンクそのものも触らない");
        // tmp そのものがリンクなら中を見ない
        let tmp_link = t.base.join("tmplink");
        assert!(make_link(&keep_outside, &tmp_link));
        fs::create_dir_all(keep_outside.join("memoanima-pick-X")).unwrap();
        assert_eq!(mio::cleanup_pick_dirs(&tmp_link, later), 0);
        assert!(keep_outside.join("memoanima-pick-X").exists());
    }
}

// V234 部B（A-168 の 1）: 選ぶ道で 512MiB を超えた物は、黙って落とさず名札の無い印（tag 空・size 0）で返す。受け取りの道では返さない
// （数に入れると、ネイティブが OS の Inbox の写しを消してしまう＝V232 の決め）
#[test]
fn v234_pick_too_big_is_marked_not_dropped() {
    use super::ios_io::take_json;
    let t = T::new("v234big");
    fs::create_dir_all(&t.base).unwrap();
    let small = t.base.join("s.memoanima");
    fs::write(&small, b"x").unwrap();
    let big = t.base.join("b.memoanima");
    fs::File::create(&big).unwrap().set_len(mio::WORK_MAX + 1).unwrap();
    let js = |p: &Path, n: &str| format!(r#"{{"path":{},"name":"{n}"}}"#, serde_json::to_string(&p.to_string_lossy()).unwrap());
    let list = format!("[{},{},{}]", js(&small, "s.memoanima"), js(&big, "b.memoanima"), r#"{"path":"","name":"c.memoanima","tooBig":true}"#);
    let v: Vec<mio::InItem> = serde_json::from_str(&take_json(&t.io, &list, false)).unwrap();
    assert_eq!(v.len(), 3);
    assert!(!v[0].tag.is_empty() && v[0].name == "s.memoanima");
    assert!(v[1].tag.is_empty() && v[1].name == "b.memoanima" && v[1].size == 0, "大きすぎた物は印");
    assert!(v[2].tag.is_empty() && v[2].name == "c.memoanima", "ネイティブが止めた物も印");
    let fs_small = t.base.join("s2.memoanima");
    fs::write(&fs_small, b"y").unwrap();
    let list = format!("[{},{},{}]", js(&fs_small, "s2.memoanima"), js(&big, "b.memoanima"), r#"{"path":"","name":"c.memoanima","tooBig":true}"#);
    let r: Vec<mio::InItem> = serde_json::from_str(&take_json(&t.io, &list, true)).unwrap();
    assert_eq!(r.len(), 1, "受け取りの道では印を入れない（数は写せた物だけ）");
    assert!(!r[0].tag.is_empty());
}

// =====================================================================================
// V235 (A-178): 閉じているときの受け取り（Documents/Inbox に残った OS の写しを、前に出たときに 1 件ずつ受け取りへ回す）
// =====================================================================================
mod v235_inbox {
    use super::super::ios_io::{receive_opened, receive_os_inbox, receive_os_inbox_with, InboxSweep, InboxSweepHooks, INBOX_FRESH};
    use super::*;
    use std::cell::Cell;

    /// Documents・Inbox・控えのファイル。「今」は 1 分先（書いたばかりの物を新しすぎるにしない）
    fn setup(tag: &str) -> (T, PathBuf, PathBuf, PathBuf, SystemTime) {
        let t = T::new(tag);
        let docs = t.base.join("Documents");
        let inbox = docs.join("Inbox");
        fs::create_dir_all(&inbox).unwrap();
        let book = t.base.join("config").join("inbox-skipped.json");
        (t, docs, inbox, book, SystemTime::now() + Duration::from_secs(60))
    }
    fn names(v: &[mio::InItem]) -> Vec<String> {
        let mut n: Vec<String> = v.iter().map(|i| i.name.clone()).collect();
        n.sort();
        n
    }
    fn book_rows(book: &Path) -> usize {
        fs::read_to_string(book).ok().and_then(|s| serde_json::from_str::<Vec<serde_json::Value>>(&s).ok()).map(|v| v.len()).unwrap_or(0)
    }
    fn copy_of(f: &Path) -> impl FnOnce(&Path) -> i64 + '_ {
        move |tmp: &Path| mio::copy_bounded(f, tmp, mio::WORK_MAX).map(|n| n as i64).unwrap_or(-1)
    }

    #[test]
    fn v235_two_plain_files_are_taken_and_os_copies_removed() {
        let (t, docs, inbox, book, later) = setup("v235two");
        fs::write(inbox.join("a.memoanima"), b"AAAA").unwrap();
        fs::write(inbox.join("b.kwz"), b"KFH\x14bb").unwrap();
        let s = receive_os_inbox(&t.io, &docs, &book, later);
        assert_eq!(s, InboxSweep { taken: 2, kept: 0, later: 0, tried: 2 });
        assert!(!inbox.join("a.memoanima").exists() && !inbox.join("b.kwz").exists(), "写せた 2 件の OS の写しは消す");
        assert!(inbox.is_dir(), "Inbox のフォルダそのものは消さない");
        let got = mio::in_take_received(&t.io, SESSION).unwrap();
        assert_eq!(names(&got), vec!["a.memoanima", "b.kwz"], "2 件とも受け取りの印つきで一時の場所へ");
        let a = got.iter().find(|i| i.name == "a.memoanima").unwrap();
        assert_eq!(a.size, 4);
        // 2 回目は何もしない（もう無い）
        assert_eq!(receive_os_inbox(&t.io, &docs, &book, later), InboxSweep::default());
        assert!(mio::in_take_received(&t.io, SESSION).unwrap().is_empty());
    }

    #[test]
    fn v235_too_big_and_unreadable_are_kept_booked_and_not_retried_until_changed() {
        let (t, docs, inbox, book, later) = setup("v235keep");
        fs::write(inbox.join("big.memoanima"), b"0123456789").unwrap(); // 門番（試験では 8 バイト）を超える
        fs::write(inbox.join("u.kwz"), b"KFH").unwrap(); // 読めない（試験の差し替え）
        fs::write(inbox.join("ok.kwz"), b"KFH").unwrap();
        let reads = Cell::new(0u32);
        let readable = |p: &Path| {
            reads.set(reads.get() + 1);
            p.file_name().map(|n| n != "u.kwz").unwrap_or(false)
        };
        let hooks = InboxSweepHooks { max: 8, readable: &readable, after_copy: &|| {}, before_delete: &|| {} };
        let s = receive_os_inbox_with(&t.io, &docs, &book, later, &hooks);
        assert_eq!(s, InboxSweep { taken: 1, kept: 2, later: 0, tried: 1 });
        assert!(inbox.join("big.memoanima").exists() && inbox.join("u.kwz").exists(), "写せない物の OS の写しは残す");
        assert!(!inbox.join("ok.kwz").exists());
        assert_eq!(mio::in_take_received(&t.io, SESSION).unwrap().len(), 1, "受け取ったのは 1 件だけ（写せない物は一時の場所に入らない）");
        let bt = fs::read_to_string(&book).unwrap();
        assert!(!bt.contains("big") && !bt.contains("u.kwz"), "控えに名前を書かない（W-10）");
        assert_eq!(book_rows(&book), 2, "控えは 2 行");
        // 2 回目: 控えにあるので試さない（読めるかも見ない）
        reads.set(0);
        let s2 = receive_os_inbox_with(&t.io, &docs, &book, later, &hooks);
        assert_eq!(s2, InboxSweep { taken: 0, kept: 2, later: 0, tried: 0 });
        assert_eq!(reads.get(), 0, "控えにある物は試し直さない");
        // 大きさが変わったら試し直す（小さくなったので受け取れる）
        fs::write(inbox.join("big.memoanima"), b"0123").unwrap();
        let s3 = receive_os_inbox_with(&t.io, &docs, &book, later + Duration::from_secs(60), &hooks);
        assert_eq!(s3, InboxSweep { taken: 1, kept: 1, later: 0, tried: 1 });
        assert!(!inbox.join("big.memoanima").exists());
        // 時刻だけが変わっても試し直す（読めないままなので、もう一度控える）
        fs::OpenOptions::new().write(true).open(inbox.join("u.kwz")).unwrap().set_modified(SystemTime::now() - Duration::from_secs(3600)).unwrap();
        reads.set(0);
        let s4 = receive_os_inbox_with(&t.io, &docs, &book, later + Duration::from_secs(60), &hooks);
        assert_eq!((s4.kept, s4.tried, reads.get()), (1, 0, 1), "時刻が変われば読めるかをもう一度見る");
        assert!(inbox.join("u.kwz").exists());
        assert_eq!(book_rows(&book), 1, "同じ名前の古い行は置き換える");
        // 消えた物の行は控えから捨てる
        fs::remove_file(inbox.join("u.kwz")).unwrap();
        receive_os_inbox_with(&t.io, &docs, &book, later, &hooks);
        assert_eq!(book_rows(&book), 0);
    }

    #[test]
    fn v235_too_big_by_real_gate_is_not_copied() {
        // 製品の門番（512MiB）を超える物は、写さずに残して控える（中身は書かない＝穴のあるファイル）
        let (t, docs, inbox, book, later) = setup("v235real");
        fs::File::create(inbox.join("huge.memoanima")).unwrap().set_len(mio::WORK_MAX + 1).unwrap();
        let s = receive_os_inbox(&t.io, &docs, &book, later);
        assert_eq!(s, InboxSweep { taken: 0, kept: 1, later: 0, tried: 0 });
        assert!(inbox.join("huge.memoanima").exists());
        assert_eq!(fs::read_dir(t.io.inbox()).map(|r| r.count()).unwrap_or(0), 0, "一時の場所に何も作らない");
        assert_eq!(receive_os_inbox(&t.io, &docs, &book, later), InboxSweep { taken: 0, kept: 1, later: 0, tried: 0 });
        let _ = fs::remove_file(inbox.join("huge.memoanima"));
    }

    #[test]
    fn v235_grows_past_gate_while_copying_is_kept_and_booked() {
        // 見たときは門番の中・写すときに門番を超えた（写している途中で止める）: 写さずに残して控える
        let (t, docs, inbox, book, later) = setup("v235growbig");
        fs::write(inbox.join("g.memoanima"), b"0123").unwrap();
        let grow = |p: &Path| {
            fs::OpenOptions::new().append(true).open(p).unwrap().write_all(b"456789").unwrap();
            true
        };
        let s = receive_os_inbox_with(&t.io, &docs, &book, later, &InboxSweepHooks { max: 8, readable: &grow, after_copy: &|| {}, before_delete: &|| {} });
        assert_eq!(s, InboxSweep { taken: 0, kept: 1, later: 0, tried: 1 });
        assert!(inbox.join("g.memoanima").exists());
        assert_eq!(book_rows(&book), 1, "門番を超えた物は控える");
        assert_eq!(fs::read_dir(t.io.inbox()).unwrap().count(), 0, "名札のフォルダを残さない");
    }

    #[test]
    fn v235_links_folders_and_dot_files_are_untouched() {
        let (t, docs, inbox, book, later) = setup("v235skip");
        fs::create_dir_all(inbox.join("sub")).unwrap();
        fs::write(inbox.join("sub").join("in.kwz"), b"x").unwrap();
        fs::write(inbox.join(".hidden.kwz"), b"x").unwrap();
        let outside = t.base.join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("orig.kwz"), b"o").unwrap();
        let linked = make_link(&outside, &inbox.join("lnk"));
        #[cfg(unix)]
        std::os::unix::fs::symlink(outside.join("orig.kwz"), inbox.join("fl.kwz")).unwrap();
        let s = receive_os_inbox(&t.io, &docs, &book, later);
        assert_eq!(s, InboxSweep::default(), "フォルダ・リンク・「.」で始まる物は見ない");
        assert!(inbox.join("sub").join("in.kwz").exists() && inbox.join(".hidden.kwz").exists());
        assert!(outside.join("orig.kwz").exists(), "リンクの先は消さない");
        #[cfg(unix)]
        assert!(fs::symlink_metadata(inbox.join("fl.kwz")).is_ok(), "ファイルのリンクそのものも触らない");
        if linked {
            assert!(fs::symlink_metadata(inbox.join("lnk")).is_ok(), "リンクそのものも触らない");
            let _ = fs::remove_dir(inbox.join("lnk"));
        } else {
            eprintln!("V235: リンクを作れない＝リンクの節は Mac で見る");
        }
        assert!(mio::in_take_received(&t.io, SESSION).unwrap().is_empty());
    }

    #[test]
    fn v235_inbox_itself_link_does_nothing() {
        let t = T::new("v235inlink");
        let docs = t.base.join("Documents");
        fs::create_dir_all(&docs).unwrap();
        let outside = t.base.join("works");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("orig.memoanima"), b"x").unwrap();
        if !make_link(&outside, &docs.join("Inbox")) {
            eprintln!("V235: リンクを作れない＝この節は Mac で見る");
            return;
        }
        let s = receive_os_inbox(&t.io, &docs, &t.base.join("book.json"), SystemTime::now() + Duration::from_secs(60));
        assert_eq!(s, InboxSweep::default(), "Inbox そのものがリンクなら何もしない");
        assert!(outside.join("orig.memoanima").exists());
        assert!(mio::in_take_received(&t.io, SESSION).unwrap().is_empty());
        let _ = fs::remove_dir(docs.join("Inbox"));
    }

    #[test]
    fn v235_parent_link_outside_is_never_deleted_via_opened() {
        // V232 の試験と同じ形: Inbox の下のフォルダが外を指すリンク。その中の物は（Opened の道で写せても）消さない。見回りはリンクの中を見ない
        let (t, docs, inbox, book, later) = setup("v235plink");
        let outside = t.base.join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("orig.kwz"), b"KFH").unwrap();
        if !make_link(&outside, &inbox.join("link")) {
            eprintln!("V235: リンクを作れない＝この節は Mac で見る");
            return;
        }
        let f = inbox.join("link").join("orig.kwz");
        assert!(receive_opened(&t.io, "orig.kwz", Some(&f), Some(&docs), Some(&book), copy_of(&f)), "写すことはできる");
        assert!(outside.join("orig.kwz").exists(), "親がリンクで外を指すなら、その先は消さない");
        assert_eq!(receive_os_inbox(&t.io, &docs, &book, later), InboxSweep::default());
        assert!(outside.join("orig.kwz").exists());
        let _ = fs::remove_dir(inbox.join("link"));
    }

    #[test]
    fn v235_fresh_files_wait_and_files_changed_while_copying_wait() {
        let (t, docs, inbox, book, later) = setup("v235fresh");
        fs::write(inbox.join("new.kwz"), b"KFH").unwrap();
        let now = SystemTime::now();
        let s = receive_os_inbox(&t.io, &docs, &book, now);
        assert_eq!(s, InboxSweep { taken: 0, kept: 0, later: 1, tried: 0 }, "書いたばかりの物は次に回す");
        assert!(inbox.join("new.kwz").exists());
        assert_eq!(book_rows(&book), 0, "新しすぎる物は控えない");
        // 時刻が今より先（INBOX_FRESH の中）も次に回す
        assert_eq!(receive_os_inbox(&t.io, &docs, &book, now - INBOX_FRESH / 2).later, 1);
        // INBOX_FRESH を過ぎたら受け取る
        assert_eq!(receive_os_inbox(&t.io, &docs, &book, now + INBOX_FRESH + Duration::from_secs(1)).taken, 1);
        // 写している間に書き足された物は写さない（OS の写しは残す・一時の場所にも残さない）
        fs::write(inbox.join("grow.kwz"), b"KFH").unwrap();
        let readable = |_: &Path| true;
        let grow = || {
            let mut f = fs::OpenOptions::new().append(true).open(inbox.join("grow.kwz")).unwrap();
            f.write_all(b"more").unwrap();
        };
        let s = receive_os_inbox_with(&t.io, &docs, &book, later, &InboxSweepHooks { max: mio::WORK_MAX, readable: &readable, after_copy: &grow, before_delete: &|| {} });
        assert_eq!(s, InboxSweep { taken: 0, kept: 0, later: 1, tried: 1 });
        assert!(inbox.join("grow.kwz").exists());
        assert_eq!(book_rows(&book), 0, "書き足された物は控えない（次に試す）");
        assert_eq!(mio::in_take_received(&t.io, SESSION).unwrap().len(), 1, "受け取ったのは先の 1 件だけ");
        assert_eq!(fs::read_dir(t.io.inbox()).unwrap().count(), 1, "書き足された物の名札のフォルダは残さない");
    }

    /// 2 つの道（Opened の受け取りと見回り）が同じ 1 件を同時に扱っても、1 回だけ入る。先に写し始めた方が終わるまで、もう片方は待つ
    #[test]
    fn v235_opened_and_sweep_at_the_same_time_take_once() {
        let readable = |_: &Path| true;
        // ① Opened が写している途中に見回りが来る
        {
            let (t, docs, inbox, book, later) = setup("v235both1");
            let f = inbox.join("x.kwz");
            fs::write(&f, b"KFH\x14x").unwrap();
            let (tx, rx) = std::sync::mpsc::channel::<()>();
            let (io2, docs2, f2) = (t.io.clone(), docs.clone(), f.clone());
            let th = std::thread::spawn(move || {
                receive_opened(&io2, "x.kwz", Some(&f2), Some(&docs2), None, |tmp| {
                    let n = mio::copy_bounded(&f2, tmp, mio::WORK_MAX).map(|n| n as i64).unwrap_or(-1);
                    tx.send(()).unwrap();
                    std::thread::sleep(Duration::from_millis(400));
                    n
                })
            });
            rx.recv().unwrap();
            let s = receive_os_inbox(&t.io, &docs, &book, later);
            assert!(th.join().unwrap(), "Opened の道は受け取った");
            assert_eq!(s.taken, 0, "見回りは同じ 1 件を入れない");
            assert_eq!(mio::in_take_received(&t.io, SESSION).unwrap().len(), 1, "1 回だけ入る（①）");
            assert!(!f.exists());
        }
        // ② 見回りが写している途中に Opened が来る
        {
            let (t, docs, inbox, book, later) = setup("v235both2");
            let f = inbox.join("y.kwz");
            fs::write(&f, b"KFH\x14y").unwrap();
            let (tx, rx) = std::sync::mpsc::channel::<()>();
            let (io2, docs2, f2) = (t.io.clone(), docs.clone(), f.clone());
            let th = std::thread::spawn(move || {
                rx.recv().unwrap();
                receive_opened(&io2, "y.kwz", Some(&f2), Some(&docs2), None, copy_of(&f2))
            });
            let slow = || {
                tx.send(()).unwrap();
                std::thread::sleep(Duration::from_millis(400));
            };
            let s = receive_os_inbox_with(&t.io, &docs, &book, later, &InboxSweepHooks { max: mio::WORK_MAX, readable: &readable, after_copy: &slow, before_delete: &|| {} });
            assert_eq!(s.taken, 1);
            assert!(!th.join().unwrap(), "Opened の道は、見回りが受け取って消した物を入れない");
            assert_eq!(mio::in_take_received(&t.io, SESSION).unwrap().len(), 1, "1 回だけ入る（②）");
        }
        // ③ 見回りが 2 つ同時に走っても 1 回だけ
        {
            let (t, docs, inbox, book, later) = setup("v235both3");
            fs::write(inbox.join("z.kwz"), b"KFH\x14z").unwrap();
            let (tx, rx) = std::sync::mpsc::channel::<()>();
            let (io2, docs2, book2) = (t.io.clone(), docs.clone(), book.clone());
            let th = std::thread::spawn(move || {
                rx.recv().unwrap();
                receive_os_inbox(&io2, &docs2, &book2, later)
            });
            let slow = || {
                tx.send(()).unwrap();
                std::thread::sleep(Duration::from_millis(400));
            };
            let s = receive_os_inbox_with(&t.io, &docs, &book, later, &InboxSweepHooks { max: mio::WORK_MAX, readable: &readable, after_copy: &slow, before_delete: &|| {} });
            let s2 = th.join().unwrap();
            assert_eq!(s.taken + s2.taken, 1, "1 回だけ入る（③）");
            assert_eq!(mio::in_take_received(&t.io, SESSION).unwrap().len(), 1);
        }
    }
}

// =====================================================================================
// V235 部A・部B の 独立レビューの指摘（直す前に赤を見てから直した）
// =====================================================================================
mod v235_review {
    use super::super::ios_io::{receive_one, receive_opened, receive_os_inbox, receive_os_inbox_with, InboxSweep, InboxSweepHooks};
    use super::super::{library, ops};
    use super::*;

    fn setup(tag: &str) -> (T, PathBuf, PathBuf, PathBuf, SystemTime) {
        let t = T::new(tag);
        let docs = t.base.join("Documents");
        let inbox = docs.join("Inbox");
        fs::create_dir_all(&inbox).unwrap();
        let book = t.base.join("config").join("inbox-skipped.json");
        (t, docs, inbox, book, SystemTime::now() + Duration::from_secs(60))
    }
    fn copy_of(f: &Path) -> impl FnOnce(&Path) -> i64 + '_ {
        move |tmp: &Path| mio::copy_bounded(f, tmp, mio::WORK_MAX).map(|n| n as i64).unwrap_or(-1)
    }

    /// ★止める 1: 写したあとで、同じ名前の別の物に替わっていたら（OS が次の受け取りで置いた等）、その別の物を消さない。
    /// 写している間に替わったなら受け取らない（替わる前の中身と替わったあとの中身が混ざりうる）
    #[test]
    fn v235_replaced_same_name_is_not_deleted_nor_taken() {
        let (t, docs, inbox, _book, _later) = setup("v235same");
        let f = inbox.join("a.memoanima");
        fs::write(&f, b"OLD-CONTENT").unwrap();
        let f2 = f.clone();
        let got = receive_one(&t.io, "a.memoanima", Some(&f), Some(&docs), |tmp| {
            let n = mio::copy_bounded(&f2, tmp, mio::WORK_MAX).map(|n| n as i64).unwrap_or(-1);
            // 写し終えたところで、OS が同じ名前の新しい受け取りを置いた
            fs::remove_file(&f2).unwrap();
            fs::write(&f2, b"NEW-CONTENT-LONGER").unwrap();
            n
        });
        assert!(!got, "写している間に替わった物は受け取らない");
        assert_eq!(fs::read(&f).unwrap(), b"NEW-CONTENT-LONGER", "替わった別の物を消さない");
        assert!(mio::in_take_received(&t.io, SESSION).unwrap().is_empty(), "一時の場所にも残さない");
    }

    /// ★D1（緑のまま通った書き換え）: 写している間に、同じ長さで中身と時刻だけが替わった物は受け取らない・消さない
    #[test]
    fn v235_same_length_rewrite_while_copying_is_not_taken() {
        let (t, docs, inbox, book, later) = setup("v235d1");
        let f = inbox.join("b.kwz");
        fs::write(&f, b"KFH-AAAA").unwrap();
        fs::OpenOptions::new().write(true).open(&f).unwrap().set_modified(SystemTime::now() - Duration::from_secs(600)).unwrap();
        let readable = |_: &Path| true;
        let rewrite = || {
            fs::write(&f, b"KFH-BBBB").unwrap(); // 同じ長さ
            fs::OpenOptions::new().write(true).open(&f).unwrap().set_modified(SystemTime::now() - Duration::from_secs(300)).unwrap();
        };
        let s = receive_os_inbox_with(&t.io, &docs, &book, later, &InboxSweepHooks { max: mio::WORK_MAX, readable: &readable, after_copy: &rewrite, before_delete: &|| {} });
        assert_eq!(s, InboxSweep { taken: 0, kept: 0, later: 1, tried: 1 });
        assert_eq!(fs::read(&f).unwrap(), b"KFH-BBBB", "書き換わった物を消さない");
        assert!(mio::in_take_received(&t.io, SESSION).unwrap().is_empty());
    }

    /// ★D2（緑のまま通った書き換え）: 門番ちょうどの大きさは受け取る（超えた物だけ残す）
    #[test]
    fn v235_exactly_at_gate_is_taken() {
        let (t, docs, inbox, book, later) = setup("v235d2");
        fs::write(inbox.join("eight.kwz"), b"01234567").unwrap();
        fs::write(inbox.join("nine.kwz"), b"012345678").unwrap();
        let readable = |_: &Path| true;
        let s = receive_os_inbox_with(&t.io, &docs, &book, later, &InboxSweepHooks { max: 8, readable: &readable, after_copy: &|| {}, before_delete: &|| {} });
        assert_eq!(s, InboxSweep { taken: 1, kept: 1, later: 0, tried: 1 });
        assert!(!inbox.join("eight.kwz").exists() && inbox.join("nine.kwz").exists());
    }

    /// ★止める 2: Opened の道で受け取ったのに OS の写しを消せなかったとき、見回りがもう一度受け取らない（控えに入れる）
    #[test]
    fn v235_opened_undeletable_copy_is_not_taken_again_by_sweep() {
        let (t, docs, inbox, book, later) = setup("v235undel");
        let f = inbox.join("c.kwz");
        fs::write(&f, b"KFH\x14c").unwrap();
        // 消せない形を作る（Windows: 消すことを許さない開き方で持つ／ほか: フォルダを書けなくする）
        #[cfg(windows)]
        let hold = {
            use std::os::windows::fs::OpenOptionsExt;
            fs::OpenOptions::new().read(true).share_mode(1 /* FILE_SHARE_READ だけ */).open(&f).unwrap()
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&inbox, fs::Permissions::from_mode(0o555)).unwrap();
        }
        let got = receive_opened(&t.io, "c.kwz", Some(&f), Some(&docs), Some(&book), copy_of(&f));
        #[cfg(windows)]
        drop(hold);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&inbox, fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert!(got, "写すことはできた");
        if !f.exists() {
            eprintln!("V235: OS の写しを消せない形を作れなかった（root など）＝この節は飛ばす");
            return;
        }
        let s = receive_os_inbox(&t.io, &docs, &book, later);
        assert_eq!(s.taken, 0, "見回りは、Opened の道が受け取った物をもう一度受け取らない");
        assert_eq!(mio::in_take_received(&t.io, SESSION).unwrap().len(), 1, "1 回だけ入る");
        assert!(f.exists(), "消せなかった OS の写しは残る（次に消せるかは OS 次第）");
    }

    /// ★止める 3: iOS で隠した「Inbox」は、作品の置き場にもならない（作品を移す先・取り込みの先・zip のアルバム）。iOS でなければ今までどおり
    #[test]
    fn v235_hidden_inbox_is_not_a_destination() {
        let t = T::new("v235hide");
        t.ready();
        let a = t.album("A");
        let inbox = t.album("Inbox");
        fs::write(a.join("w.memoanima"), pv6("w")).unwrap();
        library::TEST_HIDE_OS_INBOX.with(|c| c.set(true));
        let moved = ops::move_work(&t.d, "A", "w.memoanima", "Inbox");
        let tag = mio::in_put(&t.io, "x.memoanima", &pv6("x"), false).unwrap();
        let imported = mio::in_import(&t.d, &t.io, &tag, "Inbox", "x");
        let tag2 = mio::in_put(&t.io, "x.memoanima", &pv6("x2"), false).unwrap();
        let imported_lower = mio::in_import(&t.d, &t.io, &tag2, "inbox", "x");
        let z = zip_of(&[("Inbox/z.kwz", KWZ, false, 0x0800, 0)]);
        let tag3 = mio::in_put(&t.io, "z.zip", &z, false).unwrap();
        let zr = mio::in_import(&t.d, &t.io, &tag3, "A", "x");
        library::TEST_HIDE_OS_INBOX.with(|c| c.set(false));
        assert!(moved.is_err(), "隠した Inbox へ作品を移さない");
        assert!(a.join("w.memoanima").exists());
        assert!(imported.is_err() && imported_lower.is_err(), "隠した Inbox へ取り込まない（大小を問わない）");
        let zr = zr.expect("zip は取り込める");
        let placed = zipio::placed_names(&zr.placed);
        assert!(placed.iter().all(|p| !p.to_lowercase().starts_with("inbox/")), "zip の Inbox のフォルダは隠した Inbox へ入れない: {placed:?}");
        assert_eq!(names_in_dir(&inbox).len(), 0, "隠した Inbox に何も書かない");
        // iOS でなければ今までどおり（Inbox もふつうのアルバム）
        assert!(ops::move_work(&t.d, "A", "w.memoanima", "Inbox").is_ok());
    }
    fn names_in_dir(p: &Path) -> Vec<String> {
        fs::read_dir(p).map(|r| r.flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect()).unwrap_or_default()
    }
}

// V235 部A・部B の 独立レビュー 2 回目の指摘（直す前に赤を見てから直した）
mod v235_review2 {
    use super::super::ios_io::{receive_one_detail, receive_opened_with, receive_os_inbox, receive_os_inbox_with, InboxSweepHooks};
    use super::*;

    fn setup(tag: &str) -> (T, PathBuf, PathBuf, PathBuf, SystemTime) {
        let t = T::new(tag);
        let docs = t.base.join("Documents");
        let inbox = docs.join("Inbox");
        fs::create_dir_all(&inbox).unwrap();
        let book = t.base.join("config").join("inbox-skipped.json");
        (t, docs, inbox, book, SystemTime::now() + Duration::from_secs(60))
    }
    fn replace_with(f: &Path, body: &[u8]) {
        fs::remove_file(f).unwrap();
        fs::write(f, body).unwrap();
    }

    /// ★M2（緑のまま通った書き換え）: 受け取ったあと・消す直前に同じ名前の別の物に替わったら、その別の物を消さない
    #[test]
    fn v235_replaced_just_before_delete_is_kept() {
        let (t, docs, inbox, _book, _later) = setup("v235predel");
        let f = inbox.join("a.kwz");
        fs::write(&f, b"KFH\x14old").unwrap();
        let f2 = f.clone();
        let (ok, _) = receive_one_detail(&t.io, "a.kwz", Some(&f), Some(&docs), |tmp| mio::copy_bounded(&f, tmp, mio::WORK_MAX).map(|n| n as i64).unwrap_or(-1), &|| replace_with(&f2, b"KFH\x14next-receive"));
        assert!(ok, "前の物は受け取った");
        assert_eq!(fs::read(&f).unwrap(), b"KFH\x14next-receive", "替わった別の物（次の受け取り）を消さない");
        assert_eq!(mio::in_take_received(&t.io, SESSION).unwrap().len(), 1);
    }

    /// ★独立レビュー 2 回目の止める: 下のフォルダ（Inbox/sub）の物を受け取って消せなかったとき、直下の同じ名前・大きさ・時刻の物を控えに入れない
    #[test]
    fn v235_nested_undeletable_does_not_book_the_direct_child() {
        let (t, docs, inbox, book, later) = setup("v235nested");
        fs::create_dir_all(inbox.join("sub")).unwrap();
        let nested = inbox.join("sub").join("same.kwz");
        let direct = inbox.join("same.kwz");
        fs::write(&nested, b"KFH\x14same").unwrap();
        fs::write(&direct, b"KFH\x14same").unwrap();
        let tm = SystemTime::now() - Duration::from_secs(3600);
        for f in [&nested, &direct] {
            fs::OpenOptions::new().write(true).open(f).unwrap().set_modified(tm).unwrap();
        }
        #[cfg(windows)]
        let hold = {
            use std::os::windows::fs::OpenOptionsExt;
            fs::OpenOptions::new().read(true).share_mode(1).open(&nested).unwrap()
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(inbox.join("sub"), fs::Permissions::from_mode(0o555)).unwrap();
        }
        let ok = super::super::ios_io::receive_opened(&t.io, "same.kwz", Some(&nested), Some(&docs), Some(&book), |tmp| mio::copy_bounded(&nested, tmp, mio::WORK_MAX).map(|n| n as i64).unwrap_or(-1));
        #[cfg(windows)]
        drop(hold);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(inbox.join("sub"), fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert!(ok);
        if !nested.exists() {
            eprintln!("V235: OS の写しを消せない形を作れなかった（root など）＝この節は飛ばす");
            return;
        }
        let s = receive_os_inbox(&t.io, &docs, &book, later);
        assert_eq!(s.taken, 1, "直下の物は控えに入っていない＝見回りが受け取る");
        assert!(!direct.exists());
    }

    /// ★M4（緑のまま通った書き換え）: zip の「inbox」（小文字・混ざり）のフォルダも、隠した Inbox へ入れない
    #[test]
    fn v235_zip_inbox_folder_any_case_is_renamed() {
        let t = T::new("v235zipcase");
        t.ready();
        t.album("A");
        let inbox = t.album("Inbox");
        super::super::library::TEST_HIDE_OS_INBOX.with(|c| c.set(true));
        let z = zip_of(&[("inbox/z.kwz", KWZ, false, 0x0800, 0), ("INBOX/y.kwz", KWZ, false, 0x0800, 0)]);
        let tag = mio::in_put(&t.io, "z.zip", &z, false).unwrap();
        let r = mio::in_import(&t.d, &t.io, &tag, "A", "x");
        super::super::library::TEST_HIDE_OS_INBOX.with(|c| c.set(false));
        let placed = zipio::placed_names(&r.expect("取り込める").placed);
        assert!(placed.iter().all(|p| !p.to_lowercase().starts_with("inbox/")), "{placed:?}");
        assert_eq!(fs::read_dir(&inbox).unwrap().count(), 0);
    }

    /// ★独立レビュー 2 回目の止める: Opened の道で受け取ったあと同じ名前の別の物に替わったら、その別の物を控えない（見回りが受け取れる）
    #[test]
    fn v235_opened_does_not_book_a_different_same_name_file() {
        let (t, docs, inbox, book, later) = setup("v235nobook");
        let f = inbox.join("b.kwz");
        fs::write(&f, b"KFH\x14first").unwrap();
        let f2 = f.clone();
        let ok = receive_opened_with(&t.io, "b.kwz", Some(&f), Some(&docs), Some(&book), |tmp| mio::copy_bounded(&f, tmp, mio::WORK_MAX).map(|n| n as i64).unwrap_or(-1), &|| replace_with(&f2, b"KFH\x14second-longer"));
        assert!(ok);
        assert_eq!(fs::read(&f).unwrap(), b"KFH\x14second-longer", "替わった物は消さない");
        // 見回りは、替わった物（まだ受け取っていない）を受け取る
        let s = receive_os_inbox(&t.io, &docs, &book, later);
        assert_eq!(s.taken, 1, "控えに入っていない＝見回りが受け取る");
        assert_eq!(mio::in_take_received(&t.io, SESSION).unwrap().len(), 2, "2 つとも 1 回ずつ入る");
        let _ = receive_os_inbox_with;
        let _: Option<InboxSweepHooks> = None;
    }
}

// V235 部F の独立レビューの指摘（直す前に赤を見てから直した）
mod v235_review3 {
    use super::super::ios_io::{file_identity, inbox_book_add, receive_os_inbox, receive_os_inbox_with, InboxSweepHooks};
    use super::*;

    /// ★直す: 見回りの途中で OS が新しい物を置き、Opened の道がそれを受け取って（消せずに）控えたとき、見回りの最後の刈り込みがその控えを捨てない
    ///  （捨てると、次の見回りがもう一度受け取る）
    #[test]
    fn v235_prune_keeps_a_booking_made_during_the_sweep() {
        let t = T::new("v235prune");
        let docs = t.base.join("Documents");
        let inbox = docs.join("Inbox");
        fs::create_dir_all(&inbox).unwrap();
        let book = t.base.join("config").join("inbox-skipped.json");
        let later = SystemTime::now() + Duration::from_secs(60);
        fs::write(inbox.join("a.kwz"), b"KFH\x14a").unwrap();
        let x = inbox.join("x.kwz");
        let readable = |_: &Path| true;
        let during = || {
            // 見回りが a を写している間に、OS が x を置き、Opened の道が受け取って消せずに控えた（ここでは控えだけを再現する）
            fs::write(&x, b"KFH\x14x").unwrap();
            fs::OpenOptions::new().write(true).open(&x).unwrap().set_modified(SystemTime::now() - Duration::from_secs(600)).unwrap();
            inbox_book_add(&book, &x, &file_identity(&x).unwrap());
        };
        let s = receive_os_inbox_with(&t.io, &docs, &book, later, &InboxSweepHooks { max: mio::WORK_MAX, readable: &readable, after_copy: &during, before_delete: &|| {} });
        assert_eq!(s.taken, 1, "a は受け取る");
        let s2 = receive_os_inbox(&t.io, &docs, &book, later);
        assert_eq!(s2.taken, 0, "Opened の道が受け取って控えた x を、次の見回りがもう一度受け取らない");
        assert!(x.exists());
    }
}

// =====================================================================================
// ★V236 (A-178): 閉じているときの受け取りのつなぎ（前に出たときに見回りを走らせる口の決まり・`/var` と `/private/var`）
// =====================================================================================
mod v236_inbox {
    use super::super::ios_io::{
        is_os_inbox_copy, real_places, receive_opened, receive_os_inbox, sweep_begin, sweep_end, sweep_entry, sweep_log_line, sweep_notifies, InboxSweep, SweepGuard, SWEEP_BUSY,
        SWEEP_NOT_READY, SWEEP_STARTED,
    };
    use super::*;
    use std::sync::Mutex;

    fn copy_of(f: &Path) -> impl FnOnce(&Path) -> i64 + '_ {
        move |tmp: &Path| mio::copy_bounded(f, tmp, mio::WORK_MAX).map(|n| n as i64).unwrap_or(-1)
    }
    fn book_rows(book: &Path) -> usize {
        fs::read_to_string(book).ok().and_then(|s| serde_json::from_str::<Vec<serde_json::Value>>(&s).ok()).map(|v| v.len()).unwrap_or(0)
    }

    /// iOS の実機の形: 同じ Documents を 2 つの字で指す（`var` は `private/var` へのリンク）。作れなければ None（Windows の cargo test の子）
    fn var_shape(tag: &str) -> Option<(T, PathBuf, PathBuf, PathBuf)> {
        let t = T::new(tag);
        let real = t.base.join("private").join("var");
        fs::create_dir_all(real.join("Documents").join("Inbox")).unwrap();
        let alias = t.base.join("var");
        if !make_link(&real, &alias) {
            eprintln!("V236: リンクを作れない＝この節は Mac・Linux で見る");
            return None;
        }
        let book = t.base.join("config").join("inbox-skipped.json");
        Some((t, alias.join("Documents"), real.join("Documents"), book))
    }

    #[test]
    fn v236_var_and_private_var_opened_copy_is_removed() {
        // Documents は `var/…`（document_dir の形）・受け取りの URL は `private/var/…`
        let Some((t, docs_alias, docs_real, book)) = var_shape("v236var") else { return };
        let f = docs_real.join("Inbox").join("a.memoanima");
        fs::write(&f, b"AAAA").unwrap();
        assert!(!is_os_inbox_copy(&f, &docs_alias), "字の上の比べだけでは Inbox の中と分からない形（この試験の前提）");
        assert!(receive_opened(&t.io, "a.memoanima", Some(&f), Some(&docs_alias), Some(&book), copy_of(&f)));
        assert!(!f.exists(), "受け取ったら OS の写しは消える（字が違っても同じ場所）");
        assert_eq!(mio::in_take_received(&t.io, SESSION).unwrap().len(), 1);
        // 見回りは Documents の字のまま（`var/…`）で回る＝もう無いので何もしない（同じ物が 2 回入らない）
        assert_eq!(receive_os_inbox(&t.io, &docs_alias, &book, SystemTime::now() + Duration::from_secs(60)), InboxSweep::default());
        assert!(mio::in_take_received(&t.io, SESSION).unwrap().is_empty());
    }

    #[test]
    fn v236_var_shape_reversed_is_removed_too() {
        // 逆の形（Documents が `private/var/…`・URL が `var/…`）でも同じ
        let Some((t, docs_alias, docs_real, book)) = var_shape("v236rev") else { return };
        let f = docs_alias.join("Inbox").join("b.kwz");
        fs::write(&f, b"KFH\x14").unwrap();
        assert!(receive_opened(&t.io, "b.kwz", Some(&f), Some(&docs_real), Some(&book), copy_of(&f)));
        assert!(!docs_real.join("Inbox").join("b.kwz").exists());
        assert_eq!(book_rows(&book), 0, "消せたので控えない");
    }

    #[test]
    fn v236_var_shape_parent_link_outside_is_still_kept() {
        // 本当の場所を取っても、親がリンクで外を指す物は Inbox の写しとして扱わない（消さない）
        let Some((t, docs_alias, docs_real, book)) = var_shape("v236plink") else { return };
        let outside = t.base.join("outside");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("orig.kwz"), b"KFH").unwrap();
        assert!(make_link(&outside, &docs_real.join("Inbox").join("link")));
        let f = docs_real.join("Inbox").join("link").join("orig.kwz");
        assert!(receive_opened(&t.io, "orig.kwz", Some(&f), Some(&docs_alias), Some(&book), copy_of(&f)), "写すことはできる");
        assert!(outside.join("orig.kwz").exists(), "親がリンクで外を指すなら、その先は消さない");
        // ファイルそのものがリンクの物も消さない（リンクの先も）
        fs::write(outside.join("target.kwz"), b"KFH").unwrap();
        let l = docs_real.join("Inbox").join("l.kwz");
        // ★V237: ファイルへのリンクは Windows のジャンクションでは作れない（フォルダだけ）＝ここから先は Mac・Linux で見る
        if !make_link(&outside.join("target.kwz"), &l) {
            eprintln!("V237: ファイルへのリンクを作れない＝この節の残りは Mac・Linux で見る");
            return;
        }
        let _ = receive_opened(&t.io, "l.kwz", Some(&l), Some(&docs_alias), Some(&book), copy_of(&l));
        assert!(outside.join("target.kwz").exists() && fs::symlink_metadata(&l).is_ok(), "リンクそのものも、その先も消さない");
        // Inbox の中のリンクが、Inbox の中の別の物を指す: リンクは受け取らない・指す先（まだ受け取っていない別の物）も消さない
        // （本当の場所を取るときにファイルそのもののリンクまで解くと、指す先を「受け取った」として消してしまう）
        let real = docs_real.join("Inbox").join("real.kwz");
        fs::write(&real, b"KFH").unwrap();
        let inner = docs_real.join("Inbox").join("inner.kwz");
        assert!(make_link(&real, &inner));
        assert!(!receive_opened(&t.io, "inner.kwz", Some(&inner), Some(&docs_alias), Some(&book), copy_of(&inner)), "Inbox の中のリンクは受け取らない");
        assert!(real.exists() && fs::symlink_metadata(&inner).is_ok(), "指す先も、リンクも残る");
    }

    #[test]
    fn v236_real_places_rules() {
        let t = T::new("v236real");
        let docs = t.base.join("Documents");
        fs::create_dir_all(docs.join("Inbox")).unwrap();
        let f = docs.join("Inbox").join("x.kwz");
        fs::write(&f, b"K").unwrap();
        let (rf, rd) = real_places(&f, &docs).expect("あるものは取れる");
        assert!(is_os_inbox_copy(&rf, &rd));
        assert_eq!(rf.file_name(), f.file_name(), "ファイルの名前はそのまま（ファイルそのもののリンクは解かない）");
        assert!(real_places(&docs.join("Inbox").join("..").join("x"), &docs).is_none(), "「..」のある字は取らない");
        assert!(real_places(&t.base.join("none").join("x"), &docs).is_none(), "親が無ければ取れない＝呼ぶ側は渡された字のまま");
    }

    #[test]
    fn v236_sweep_entry_rules() {
        // 置き場がまだ: -1・走らせない
        static B1: AtomicBool = AtomicBool::new(false);
        let spawned = Arc::new(AtomicU64::new(0));
        let sp = spawned.clone();
        let r = sweep_entry(&B1, None, move |_f| { sp.fetch_add(1, Ordering::SeqCst); }, |_s| {});
        assert_eq!(r, SWEEP_NOT_READY);
        assert_eq!(spawned.load(Ordering::SeqCst), 0);
        assert!(sweep_begin(&B1), "-1 のときは走っている印を立てない");
        sweep_end(&B1);

        // もう走っている: 0・走らせない
        let t = T::new("v236entry");
        let docs = t.base.join("Documents");
        let inbox = docs.join("Inbox");
        fs::create_dir_all(&inbox).unwrap();
        let book = t.base.join("config").join("inbox-skipped.json");
        static B2: AtomicBool = AtomicBool::new(false);
        assert!(sweep_begin(&B2));
        let sp = spawned.clone();
        let r = sweep_entry(&B2, Some((t.io.clone(), docs.clone(), book.clone())), move |_f| { sp.fetch_add(1, Ordering::SeqCst); }, |_s| {});
        assert_eq!(r, SWEEP_BUSY);
        assert_eq!(spawned.load(Ordering::SeqCst), 0);
        sweep_end(&B2);

        // 走らせた: 1・呼んだスレッドでは写さない（渡された手が走らせるまで何も起きない）・終わったら印を下ろして結果を渡す
        fs::write(inbox.join("a.kwz"), b"KFH").unwrap();
        let old = SystemTime::now() - Duration::from_secs(120);
        fs::File::options().write(true).open(inbox.join("a.kwz")).unwrap().set_modified(old).unwrap();
        let held: Arc<Mutex<Option<Box<dyn FnOnce() + Send>>>> = Arc::new(Mutex::new(None));
        let h2 = held.clone();
        let got: Arc<Mutex<Option<InboxSweep>>> = Arc::new(Mutex::new(None));
        let g2 = got.clone();
        let r = sweep_entry(&B2, Some((t.io.clone(), docs.clone(), book.clone())), move |f| { *h2.lock().unwrap() = Some(f); }, move |s| { *g2.lock().unwrap() = Some(s); });
        assert_eq!(r, SWEEP_STARTED);
        assert!(inbox.join("a.kwz").exists(), "口を呼んだスレッドでは写さない");
        assert!(!sweep_begin(&B2), "走っている間は 2 つ目を始めない");
        let f = held.lock().unwrap().take().unwrap();
        std::thread::spawn(f).join().unwrap();
        let s = got.lock().unwrap().take().expect("走り終えたら結果を渡す");
        assert_eq!(s, InboxSweep { taken: 1, kept: 0, later: 0, tried: 1 });
        assert!(!inbox.join("a.kwz").exists());
        assert!(sweep_begin(&B2), "走り終えたら印を下ろす");
        sweep_end(&B2);
    }

    #[test]
    fn v236_sweep_flag_is_lowered_even_when_the_run_panics() {
        // 走りの途中で落ちても、走っている印は下りる（次に前に出たとき、また走れる）
        static B3: AtomicBool = AtomicBool::new(false);
        assert!(sweep_begin(&B3));
        let r = std::thread::spawn(|| {
            let _g = SweepGuard(&B3);
            panic!("v236: 試験のためにわざと落とす");
        })
        .join();
        assert!(r.is_err());
        assert!(sweep_begin(&B3), "落ちても印は下りている");
        sweep_end(&B3);
        // 口そのもの: Inbox が読めない形（Documents がファイル）でも、印は下りて結果（何もしない）が渡る
        let t = T::new("v236guard");
        let docs = t.base.join("Documents");
        fs::write(&docs, b"x").unwrap();
        static B4: AtomicBool = AtomicBool::new(false);
        let got: Arc<Mutex<Option<InboxSweep>>> = Arc::new(Mutex::new(None));
        let g2 = got.clone();
        let r = sweep_entry(&B4, Some((t.io.clone(), docs, t.base.join("book.json"))), |f| { std::thread::spawn(f).join().unwrap(); }, move |s| { *g2.lock().unwrap() = Some(s); });
        assert_eq!(r, SWEEP_STARTED);
        assert_eq!(got.lock().unwrap().take(), Some(InboxSweep::default()));
        assert!(sweep_begin(&B4));
        sweep_end(&B4);
    }

    #[test]
    fn v236_sweep_log_is_numbers_only_and_notifies_only_when_taken() {
        let s = InboxSweep { taken: 2, kept: 1, later: 3, tried: 4 };
        assert_eq!(sweep_log_line(&s), "[V236] inbox sweep taken=2 kept=1 later=3 tried=4");
        assert!(sweep_notifies(&s));
        assert!(!sweep_notifies(&InboxSweep { taken: 0, kept: 5, later: 5, tried: 5 }), "受け取れた物が無ければ画面へ知らせない（later が残っても呼び直さない）");
    }
}

// ★V236 (A-179 の⑥): 待っても読めずに飛ばした写真の印
mod v236_slow {
    use super::super::ios_io::{take_json, SKIP_SLOW, SKIP_TOO_BIG};
    use super::*;

    #[test]
    fn v236_slow_mark_only_on_pick_road_and_distinct_from_too_big() {
        let t = T::new("v236slow");
        let src = t.base.join("p.png");
        fs::write(&src, b"\x89PNG\r\n\x1a\n....").unwrap();
        let json = serde_json::json!([
            { "path": src.to_string_lossy(), "name": "p.png" },
            { "path": "", "name": "cloud", "slow": true },
            { "path": "", "name": "huge", "tooBig": true }
        ])
        .to_string();
        // 選ぶ道: 読めた 1 件＋印 2 つ（名札なし・大きさで見分ける）
        let out: Vec<mio::InItem> = serde_json::from_str(&take_json(&t.io, &json, false)).unwrap();
        assert_eq!(out.len(), 3);
        assert!(!out[0].tag.is_empty() && out[0].name == "p.png");
        assert!(out[1].tag.is_empty() && out[1].size == SKIP_SLOW, "待っても読めなかった印");
        assert!(out[2].tag.is_empty() && out[2].size == SKIP_TOO_BIG, "大きすぎた印");
        assert_ne!(SKIP_SLOW, SKIP_TOO_BIG);
        // 受け取りの道: 印は入れない（数に入ると OS の写しを消してしまう＝V232 の決め）
        fs::write(&src, b"\x89PNG\r\n\x1a\n....").unwrap();
        let out: Vec<mio::InItem> = serde_json::from_str(&take_json(&t.io, &json, true)).unwrap();
        assert_eq!(out.len(), 1);
        assert!(!out[0].tag.is_empty());
    }
}

// =====================================================================================
// ★V237 (A-181): 受け取りの印は、取り込めるか［やめる］まで残す（REQUEUE）
// =====================================================================================
mod v237_requeue {
    use super::*;

    fn recv_item(t: &T, name: &str) -> String {
        mio::in_put(&t.io, name, b"KFH\x14data", true).unwrap()
    }
    fn marks(t: &T, tag: &str) -> (bool, bool) {
        let td = t.io.inbox().join(tag);
        (td.join(mio::RECV_MARK).exists(), td.join(mio::HELD_MARK).exists())
    }

    #[test]
    fn v237_taken_item_keeps_its_mark_and_survives_cleanup_until_requeued() {
        let t = T::new("v237keep");
        let tag = recv_item(&t, "a.kwz");
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 1);
        assert_eq!(marks(&t, &tag), (false, true), "引き取ったあとも印（held）が残る");
        assert!(mio::in_take_received(&t.io, "s1").unwrap().is_empty(), "同じ画面には 2 回渡さない");
        // 片付け（24 時間より古い・起動のとき）でも消さない
        let far = SystemTime::now() + Duration::from_secs(3 * 24 * 60 * 60);
        assert_eq!(mio::cleanup(&t.io, true, far).unwrap().removed, 0, "印の残っている受け取りは片付けで消さない");
        assert!(t.io.inbox().join(&tag).join("data").is_file());
        // 取り込みに失敗 → 印に戻す → 次の受け取りの知らせで、同じ画面にもう一度出る
        mio::in_requeue(&t.io, &tag).unwrap();
        assert_eq!(marks(&t, &tag), (true, false));
        let again = mio::in_take_received(&t.io, "s1").unwrap();
        assert_eq!(again.len(), 1);
        assert_eq!(again[0].tag, tag);
        assert_eq!(again[0].name, "a.kwz");
    }

    #[test]
    fn v237_item_held_by_a_gone_screen_is_shown_again() {
        // 選ぶ箱が出ている間にアプリを止められた（画面の印が変わる）: 次の画面にもう一度渡す。次の画面の 2 回目は渡さない
        let t = T::new("v237gone");
        let tag = recv_item(&t, "w.memoanima");
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 1);
        assert_eq!(mio::in_take_received(&t.io, "s2").unwrap().len(), 1, "止められた画面が引き取った物は、次の画面にもう一度");
        assert!(mio::in_take_received(&t.io, "s2").unwrap().is_empty());
        assert_eq!(fs::read_to_string(t.io.inbox().join(&tag).join(mio::HELD_MARK)).unwrap(), "s2");
        // 引き取った印の中身が空（書く前に落ちた）: 同じ画面の字とも違う＝もう一度渡す（失わない側）
        fs::write(t.io.inbox().join(&tag).join(mio::HELD_MARK), b"").unwrap();
        assert_eq!(mio::in_take_received(&t.io, "s2").unwrap().len(), 1);
    }

    #[test]
    fn v237_show_limit_drops_the_mark_and_cleanup_removes_it_later() {
        // 回数（3 回）と日数（受け取ってから 7 日）の両方を越えた物だけ印を外す
        let t = T::new("v237max");
        let tag = recv_item(&t, "x.kwz");
        let now = SystemTime::now();
        let week = now + mio::RECV_KEEP + Duration::from_secs(60);
        for i in 1..=mio::RECV_SHOW_MAX {
            assert_eq!(mio::in_take_received_at(&t.io, &format!("s{i}"), now).unwrap().len(), 1, "{i} 回目は出る");
            mio::in_requeue(&t.io, &tag).unwrap();
        }
        // 回数は越えたが、まだ 7 日たっていない: 出る（空きを作った次の日にも取り込める）
        assert_eq!(mio::in_take_received_at(&t.io, "s4", now + Duration::from_secs(24 * 60 * 60)).unwrap().len(), 1, "回数を越えても 7 日の間は出る");
        mio::in_requeue(&t.io, &tag).unwrap();
        // 回数も日数も越えた: 出さない・印を外す
        assert!(mio::in_take_received_at(&t.io, "z", week).unwrap().is_empty(), "両方を越えたら出さない");
        assert_eq!(marks(&t, &tag), (false, false), "印を外す");
        assert!(mio::in_take_received_at(&t.io, "z2", week).unwrap().is_empty(), "外したあとも出さない");
        assert!(t.io.inbox().join(&tag).join("data").is_file(), "一時の物はすぐには消さない（片付けに任せる）");
        let far = week + Duration::from_secs(2 * 24 * 60 * 60);
        assert_eq!(mio::cleanup(&t.io, false, far).unwrap().removed, 1, "印が外れた物は片付けで消える");
        // 日数を越えても、回数が上限の回までは出る（境の確かめ）
        let t2 = T::new("v237max2");
        let tag2 = recv_item(&t2, "y.kwz");
        for i in 1..mio::RECV_SHOW_MAX {
            assert_eq!(mio::in_take_received_at(&t2.io, &format!("s{i}"), week).unwrap().len(), 1);
            mio::in_requeue(&t2.io, &tag2).unwrap();
        }
        assert_eq!(mio::in_take_received_at(&t2.io, "last", week).unwrap().len(), 1, "上限の回は出る");
        assert_eq!(mio::RECV_SHOW_MAX, 3);
        assert_eq!(mio::RECV_KEEP, Duration::from_secs(7 * 24 * 60 * 60));
    }

    #[test]
    fn v237_import_ok_ends_the_receipt_right_after_placing() {
        // 取り込めたら名札ごと消える（受け取りの印も）＝次の画面に出ない
        let t = T::new("v237impok");
        t.ready();
        t.album("A");
        let tag = mio::in_put(&t.io, "w.memoanima", &pv6("w"), true).unwrap();
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 1);
        mio::in_import(&t.d, &t.io, &tag, "A", "w").unwrap();
        assert!(!t.io.inbox().join(&tag).exists());
        assert!(mio::in_take_received(&t.io, "s2").unwrap().is_empty());
    }

    #[test]
    fn v237_discard_ends_the_receipt() {
        // ［やめる］（in_discard）で名札ごと消える＝もう出ない
        let t = T::new("v237end");
        let tag = recv_item(&t, "a.kwz");
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 1);
        mio::in_discard(&t.io, &tag).unwrap();
        assert!(!t.io.inbox().join(&tag).exists());
        mio::in_requeue(&t.io, &tag).unwrap();
        assert!(!t.io.inbox().join(&tag).exists(), "消えた物を戻しても作らない");
        assert!(mio::in_take_received(&t.io, "s2").unwrap().is_empty());
    }

    #[test]
    fn v237_requeue_and_session_rules() {
        let t = T::new("v237rules");
        // 選ぶ道の物（受け取りでない）は戻さない（受け取りの印を作らない）
        let picked = mio::in_put(&t.io, "p.kwz", b"KFH", false).unwrap();
        mio::in_requeue(&t.io, &picked).unwrap();
        assert_eq!(marks(&t, &picked), (false, false));
        assert!(mio::in_take_received(&t.io, "s1").unwrap().is_empty());
        // 名札と画面の印の形
        assert_eq!(mio::in_requeue(&t.io, "../x").unwrap_err().0, code::BAD_REQUEST);
        assert_eq!(mio::in_take_received(&t.io, "").unwrap_err().0, code::BAD_REQUEST);
        assert_eq!(mio::in_take_received(&t.io, "../s").unwrap_err().0, code::BAD_REQUEST);
        assert_eq!(mio::in_take_received(&t.io, &"a".repeat(65)).unwrap_err().0, code::BAD_REQUEST);
        assert!(mio::in_take_received(&t.io, &"a".repeat(64)).is_ok());
        // まだ引き取っていない物を戻しても、印は 1 つのまま
        let tag = recv_item(&t, "r.kwz");
        mio::in_requeue(&t.io, &tag).unwrap();
        assert_eq!(marks(&t, &tag), (true, false));
    }

    #[test]
    fn v237_old_taken_mark_is_not_returned_and_is_cleaned() {
        // 前の版の印 taken（1 回だけ渡した物）: もう渡さない・片付けの対象のまま
        let t = T::new("v237old");
        let tag = recv_item(&t, "o.kwz");
        let td = t.io.inbox().join(&tag);
        fs::rename(td.join(mio::RECV_MARK), td.join("taken")).unwrap();
        assert!(mio::in_take_received(&t.io, "s1").unwrap().is_empty());
        let far = SystemTime::now() + Duration::from_secs(2 * 24 * 60 * 60);
        assert_eq!(mio::cleanup(&t.io, false, far).unwrap().removed, 1);
    }

    #[test]
    fn v237_unfinished_and_dataless_are_still_cleaned() {
        // 印を書く前（書きかけ）の物は、起動の片付けで今までどおり消える。印が残っていても中身が無い物は守らない
        let t = T::new("v237unf");
        let td = t.io.inbox().join("0123456789abcdef");
        fs::create_dir_all(&td).unwrap();
        fs::write(td.join("data.tmp"), b"x").unwrap();
        let td2 = t.io.inbox().join("0123456789abcde0");
        fs::create_dir_all(&td2).unwrap();
        fs::write(td2.join(mio::RECV_MARK), b"").unwrap();
        let far = SystemTime::now() + Duration::from_secs(2 * 24 * 60 * 60);
        assert_eq!(mio::cleanup(&t.io, true, far).unwrap().removed, 2);
    }
}

// =====================================================================================
// ★V237 (A-178): 読めなかった物は 24 時間で試し直す・later が残ったら 6 秒あとに 1 回だけ（RETRY）
// =====================================================================================
mod v237_retry {
    use super::super::ios_io::{receive_os_inbox_with, sweep_twice, InboxSweep, InboxSweepHooks, INBOX_RETRY, SWEEP_AGAIN_AFTER};
    use super::*;
    use std::cell::Cell;

    fn setup(tag: &str) -> (T, PathBuf, PathBuf, PathBuf, SystemTime) {
        let t = T::new(tag);
        let docs = t.base.join("Documents");
        let inbox = docs.join("Inbox");
        fs::create_dir_all(&inbox).unwrap();
        let book = t.base.join("config").join("inbox-skipped.json");
        (t, docs, inbox, book, SystemTime::now() + Duration::from_secs(60))
    }
    fn whys(book: &Path) -> Vec<String> {
        let v: Vec<serde_json::Value> = fs::read_to_string(book).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
        v.iter().map(|e| e.get("why").and_then(|w| w.as_str()).unwrap_or("").to_string()).collect()
    }

    #[test]
    fn v237_unreadable_is_retried_after_a_day_and_rebooked_if_still_unreadable() {
        let (t, docs, inbox, book, now) = setup("v237unr");
        fs::write(inbox.join("u.kwz"), b"KFH").unwrap();
        let ok = Cell::new(false);
        let reads = Cell::new(0u32);
        let readable = |_p: &Path| {
            reads.set(reads.get() + 1);
            ok.get()
        };
        let hooks = InboxSweepHooks { max: mio::WORK_MAX, readable: &readable, after_copy: &|| {}, before_delete: &|| {} };
        assert_eq!(receive_os_inbox_with(&t.io, &docs, &book, now, &hooks), InboxSweep { taken: 0, kept: 1, later: 0, tried: 0 });
        assert_eq!(whys(&book), vec!["unreadable"]);
        // 1 日たつ前は試さない（読めるかも見ない）
        let r0 = reads.get();
        let before = now + INBOX_RETRY - Duration::from_secs(1);
        assert_eq!(receive_os_inbox_with(&t.io, &docs, &book, before, &hooks).kept, 1);
        assert_eq!(reads.get(), r0, "1 日たつ前は読みに行かない");
        // 1 日たった: 試す。まだ読めなければ、また控える（控えた時刻が新しくなる＝また 1 日待つ）
        let day = now + INBOX_RETRY + Duration::from_secs(1);
        assert_eq!(receive_os_inbox_with(&t.io, &docs, &book, day, &hooks).kept, 1);
        assert_eq!(reads.get(), r0 + 1, "1 日たったら読みに行く");
        assert_eq!(receive_os_inbox_with(&t.io, &docs, &book, day + Duration::from_secs(3600), &hooks).kept, 1);
        assert_eq!(reads.get(), r0 + 1, "控え直した時刻から 1 日待つ");
        // 読めるようになって 1 日たった: 受け取る・OS の写しを消す・控えから外れる
        ok.set(true);
        let s = receive_os_inbox_with(&t.io, &docs, &book, day + INBOX_RETRY + Duration::from_secs(2), &hooks);
        assert_eq!((s.taken, s.tried), (1, 1));
        assert!(!inbox.join("u.kwz").exists());
        assert_eq!(mio::in_take_received(&t.io, SESSION).unwrap().len(), 1);
        assert!(whys(&book).is_empty(), "もう無い物の控えは捨てる");
    }

    #[test]
    fn v237_gate_and_old_rows_are_not_retried_by_time() {
        let (t, docs, inbox, book, now) = setup("v237gate");
        fs::write(inbox.join("big.memoanima"), b"0123456789").unwrap();
        let readable = |_p: &Path| true;
        let hooks = InboxSweepHooks { max: 8, readable: &readable, after_copy: &|| {}, before_delete: &|| {} };
        assert_eq!(receive_os_inbox_with(&t.io, &docs, &book, now, &hooks).kept, 1);
        assert_eq!(whys(&book), vec!["gate"]);
        let far = now + INBOX_RETRY * 3;
        let s = receive_os_inbox_with(&t.io, &docs, &book, far, &hooks);
        assert_eq!((s.kept, s.tried), (1, 0), "門番を超えた物は時間では試さない");
        assert!(inbox.join("big.memoanima").exists());
        // 前の版の控え（why も at も無い）は受け取った物と同じ＝時間では試さない（試すと 2 回入る）
        let (t2, docs2, inbox2, book2, now2) = setup("v237legacy");
        fs::write(inbox2.join("r.kwz"), b"KFH").unwrap();
        let no = |_p: &Path| false;
        let first = receive_os_inbox_with(&t2.io, &docs2, &book2, now2, &InboxSweepHooks { max: mio::WORK_MAX, readable: &no, after_copy: &|| {}, before_delete: &|| {} });
        assert_eq!(first.kept, 1);
        let mut v: Vec<serde_json::Value> = serde_json::from_str(&fs::read_to_string(&book2).unwrap()).unwrap();
        for e in v.iter_mut() {
            let o = e.as_object_mut().unwrap();
            o.remove("why");
            o.remove("at");
        }
        fs::write(&book2, serde_json::to_vec(&v).unwrap()).unwrap();
        let yes = |_p: &Path| true;
        let s2 = receive_os_inbox_with(&t2.io, &docs2, &book2, now2 + INBOX_RETRY * 3, &InboxSweepHooks { max: mio::WORK_MAX, readable: &yes, after_copy: &|| {}, before_delete: &|| {} });
        assert_eq!((s2.kept, s2.tried, s2.taken), (1, 0, 0), "前の版の控えは時間では試さない");
        assert!(inbox2.join("r.kwz").exists());
    }

    #[test]
    fn v237_booked_time_in_the_future_does_not_hold_forever() {
        // 控えた時刻が今より先（時計が戻った）: 試す（時計が追いつくまで残り続けない）
        let (t, docs, inbox, book, now) = setup("v237clock");
        fs::write(inbox.join("u.kwz"), b"KFH").unwrap();
        let no = |_p: &Path| false;
        let future = now + Duration::from_secs(30 * 24 * 60 * 60);
        assert_eq!(receive_os_inbox_with(&t.io, &docs, &book, future, &InboxSweepHooks { max: mio::WORK_MAX, readable: &no, after_copy: &|| {}, before_delete: &|| {} }).kept, 1);
        let yes = |_p: &Path| true;
        assert_eq!(receive_os_inbox_with(&t.io, &docs, &book, now, &InboxSweepHooks { max: mio::WORK_MAX, readable: &yes, after_copy: &|| {}, before_delete: &|| {} }).taken, 1);
    }

    #[test]
    fn v237_sweep_twice_reruns_once_only_when_later_remains() {
        // later が 0: 1 回だけ・待たない・結果を 1 回渡す
        let runs = Cell::new(0u32);
        let waits: Cell<Option<Duration>> = Cell::new(None);
        let mut got: Vec<InboxSweep> = Vec::new();
        sweep_twice(
            || {
                runs.set(runs.get() + 1);
                InboxSweep { taken: 1, kept: 0, later: 0, tried: 1 }
            },
            |d| waits.set(Some(d)),
            |s| got.push(s),
        );
        assert_eq!((runs.get(), waits.get()), (1, None));
        assert_eq!(got, vec![InboxSweep { taken: 1, kept: 0, later: 0, tried: 1 }]);
        // later が残る: 1 回目の結果を待つ前に渡す → 6 秒待って 1 回だけもう一度（2 回目のあとに残っても 3 回目は無い）
        let runs = Cell::new(0u32);
        let waits = Cell::new(0u32);
        let order: std::cell::RefCell<Vec<String>> = std::cell::RefCell::new(Vec::new());
        sweep_twice(
            || {
                runs.set(runs.get() + 1);
                if runs.get() == 1 {
                    InboxSweep { taken: 1, kept: 2, later: 2, tried: 2 }
                } else {
                    InboxSweep { taken: 1, kept: 2, later: 1, tried: 2 }
                }
            },
            |d| {
                assert_eq!(d, SWEEP_AGAIN_AFTER);
                waits.set(waits.get() + 1);
                order.borrow_mut().push("wait".into());
            },
            |s| order.borrow_mut().push(format!("report{}", s.later)),
        );
        assert_eq!((runs.get(), waits.get()), (2, 1));
        assert_eq!(SWEEP_AGAIN_AFTER, Duration::from_secs(6));
        assert_eq!(order.into_inner(), vec!["report2", "wait", "report1"], "1 回目の結果は待つ前に渡す・2 回目のあとに 3 回目は無い");
    }

    #[test]
    fn v237_sweep_again_takes_the_item_that_was_too_fresh() {
        // 本物の見回り 2 回: 1 回目は新しすぎて次に回す → 6 秒（試験では時計を進める）あとの 2 回目で受け取る
        let (t, docs, inbox, book, _now) = setup("v237fresh");
        fs::write(inbox.join("n.kwz"), b"KFH").unwrap();
        let clock = Cell::new(SystemTime::now());
        let yes = |_p: &Path| true;
        let hooks = InboxSweepHooks { max: mio::WORK_MAX, readable: &yes, after_copy: &|| {}, before_delete: &|| {} };
        let mut got: Vec<InboxSweep> = Vec::new();
        sweep_twice(|| receive_os_inbox_with(&t.io, &docs, &book, clock.get(), &hooks), |d| clock.set(clock.get() + d), |s| got.push(s));
        assert_eq!(got.iter().map(|s| (s.taken, s.later)).collect::<Vec<_>>(), vec![(0, 1), (1, 0)]);
        assert!(!inbox.join("n.kwz").exists());
        assert_eq!(mio::in_take_received(&t.io, SESSION).unwrap().len(), 1);
    }
}

// =====================================================================================
// ★V237（独立レビューの直す）: 書けないときは渡さない・取り込みの途中の物は渡さない
// =====================================================================================
mod v237_review2 {
    use super::*;

    #[test]
    fn v237_unwritable_count_does_not_hand_over_and_keeps_the_mark() {
        // 回数が書けない（端末の空きが無い の代わりに、回数のファイルの場所をフォルダにする）: 渡さない・印は recv に戻る（失わない・出続けない）
        let t = T::new("v237nowrite");
        let tag = mio::in_put(&t.io, "a.kwz", b"KFH", true).unwrap();
        let td = t.io.inbox().join(&tag);
        fs::create_dir_all(td.join("shown")).unwrap();
        for _ in 0..5 {
            assert!(mio::in_take_received(&t.io, "s1").unwrap().is_empty(), "書けない間は渡さない");
        }
        assert!(td.join(mio::RECV_MARK).exists() && !td.join(mio::HELD_MARK).exists(), "印は recv のまま");
        // 書けるようになったら出る
        fs::remove_dir_all(td.join("shown")).unwrap();
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 1);
    }

    #[test]
    fn v237_item_being_imported_in_this_process_is_not_handed_over() {
        // 取り込みの途中（このプロセスの印）: 戻されていても渡さない。印が古い（前のプロセス）なら渡す
        let t = T::new("v237importing");
        let tag = mio::in_put(&t.io, "a.kwz", b"KFH", true).unwrap();
        let td = t.io.inbox().join(&tag);
        fs::write(td.join(mio::IMPORTING_FILE), mio::process_mark()).unwrap();
        assert!(mio::in_take_received(&t.io, "s1").unwrap().is_empty(), "取り込みの途中の物は渡さない");
        assert!(td.join(mio::RECV_MARK).exists(), "印はそのまま");
        fs::write(td.join(mio::IMPORTING_FILE), b"0123456789abcdef").unwrap();
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 1, "前のプロセスの印は取り込みの途中ではない");
        // 取り込み（失敗）が終わると印は外れる
        let t2 = T::new("v237importing2");
        t2.ready();
        let tag2 = mio::in_put(&t2.io, "x.bin", b"not a work", true).unwrap();
        assert!(mio::in_import(&t2.d, &t2.io, &tag2, "", "x").is_err());
        assert!(!t2.io.inbox().join(&tag2).join(mio::IMPORTING_FILE).exists(), "終わったら取り込みの途中の印は外れる");
        assert!(t2.io.inbox().join(&tag2).join("data").exists(), "失敗した物は残る（戻せば次に出る）");
    }
}

// =====================================================================================
// ★V237 部A（ビルド 7 の前のレビューの直す）
// =====================================================================================
mod v237_review {
    use super::super::ios_io::{receive_opened, receive_os_inbox, sweep_notifies, InboxSweep};
    use super::*;

    fn copy_of(f: &Path) -> impl FnOnce(&Path) -> i64 + '_ {
        move |tmp: &Path| mio::copy_bounded(f, tmp, mio::WORK_MAX).map(|n| n as i64).unwrap_or(-1)
    }

    /// 見回りが受け取ったのに OS の写しを消せなかった物を、あとから来た Opened の道がもう一度受け取らない（逆の順は V235 の試験）
    #[test]
    fn v237_sweep_undeletable_copy_is_not_taken_again_by_opened() {
        let t = T::new("v237undel");
        let docs = t.base.join("Documents");
        let inbox = docs.join("Inbox");
        fs::create_dir_all(&inbox).unwrap();
        let book = t.base.join("config").join("inbox-skipped.json");
        let f = inbox.join("c.kwz");
        fs::write(&f, b"KFH\x14c").unwrap();
        let later = SystemTime::now() + Duration::from_secs(60);
        #[cfg(windows)]
        let hold = {
            use std::os::windows::fs::OpenOptionsExt;
            fs::OpenOptions::new().read(true).share_mode(1 /* FILE_SHARE_READ だけ */).open(&f).unwrap()
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&inbox, fs::Permissions::from_mode(0o555)).unwrap();
        }
        let s = receive_os_inbox(&t.io, &docs, &book, later);
        #[cfg(windows)]
        drop(hold);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&inbox, fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert_eq!(s.taken, 1, "見回りは受け取れた");
        if !f.exists() {
            eprintln!("V237: OS の写しを消せない形を作れなかった（root など）＝この節は飛ばす");
            return;
        }
        let again = receive_opened(&t.io, "c.kwz", Some(&f), Some(&docs), Some(&book), copy_of(&f));
        assert!(!again, "Opened の道は、見回りが受け取った物をもう一度受け取らない");
        assert_eq!(mio::in_take_received(&t.io, SESSION).unwrap().len(), 1, "1 回だけ入る");
        // 同じ名前でも中身が替わった物（大きさが違う）は、別の物として受け取る
        fs::write(&f, b"KFH\x14changed").unwrap();
        assert!(receive_opened(&t.io, "c.kwz", Some(&f), Some(&docs), Some(&book), copy_of(&f)), "替わった物は受け取る");
    }

    /// 見回りが「読めなかった」で控えた物は、あとから来た Opened の道（利用者がもう一度開いた）では受け取る（止めるのは「受け取った」の控えだけ）
    #[test]
    fn v237_opened_still_takes_an_item_booked_as_unreadable() {
        use super::super::ios_io::{receive_os_inbox_with, InboxSweepHooks};
        let t = T::new("v237unrop");
        let docs = t.base.join("Documents");
        let inbox = docs.join("Inbox");
        fs::create_dir_all(&inbox).unwrap();
        let book = t.base.join("config").join("inbox-skipped.json");
        let f = inbox.join("u.kwz");
        fs::write(&f, b"KFH\x14u").unwrap();
        let no = |_p: &Path| false;
        let s = receive_os_inbox_with(&t.io, &docs, &book, SystemTime::now() + Duration::from_secs(60), &InboxSweepHooks { max: mio::WORK_MAX, readable: &no, after_copy: &|| {}, before_delete: &|| {} });
        assert_eq!((s.kept, s.taken), (1, 0), "見回りは読めなかったので控えた");
        assert!(receive_opened(&t.io, "u.kwz", Some(&f), Some(&docs), Some(&book), copy_of(&f)), "Opened の道は受け取る");
        assert_eq!(mio::in_take_received(&t.io, SESSION).unwrap().len(), 1);
    }

    /// 受け取れたのが 1 件だけでも画面へ知らせる（0 件のときだけ知らせない）
    #[test]
    fn v237_one_taken_is_enough_to_notify() {
        assert!(sweep_notifies(&InboxSweep { taken: 1, kept: 0, later: 0, tried: 1 }));
        assert!(sweep_notifies(&InboxSweep { taken: 1, kept: 3, later: 2, tried: 4 }));
        assert!(!sweep_notifies(&InboxSweep { taken: 0, kept: 3, later: 2, tried: 4 }));
    }
}

// =====================================================================================
// ★V238: V237 の決まりのうち、書き換えても緑のままだった所の試験（受け取りの印・控え）
// =====================================================================================
mod v238_holes {
    use super::super::ios_io::{file_identity, inbox_book_add, receive_opened};
    use super::*;

    fn copy_of(f: &Path) -> impl FnOnce(&Path) -> i64 + '_ {
        move |tmp: &Path| mio::copy_bounded(f, tmp, mio::WORK_MAX).map(|n| n as i64).unwrap_or(-1)
    }

    /// data の時刻が今より先（時計が戻った）の物は、日数の上限で外さない（回数を越えても出続ける＝若い側）
    #[test]
    fn v238_data_time_in_the_future_is_not_dropped_by_days() {
        let t = T::new("v238future");
        let tag = mio::in_put(&t.io, "f.kwz", b"KFH\x14f", true).unwrap();
        let td = t.io.inbox().join(&tag);
        // 今（引き取りに渡す時刻）は、data を書いた時刻より 30 日前
        let now = SystemTime::now() - Duration::from_secs(30 * 24 * 60 * 60);
        for i in 1..=(mio::RECV_SHOW_MAX + 3) {
            assert_eq!(mio::in_take_received_at(&t.io, &format!("s{i}"), now).unwrap().len(), 1, "{i} 回目も出る（時刻が先の物は日数で外さない）");
            mio::in_requeue(&t.io, &tag).unwrap();
        }
        assert!(td.join(mio::RECV_MARK).exists(), "印は残る");
        // 対照: 同じ物でも、data の時刻から 7 日たった今なら、回数を越えているので外す
        let week = SystemTime::now() + mio::RECV_KEEP + Duration::from_secs(60);
        assert!(mio::in_take_received_at(&t.io, "z", week).unwrap().is_empty(), "対照: 7 日たてば外す");
        assert!(!td.join(mio::RECV_MARK).exists() && !td.join(mio::HELD_MARK).exists());
    }

    /// in_requeue は、名札のフォルダがリンクなら断る（リンクの先の印を動かさない）
    #[test]
    fn v238_requeue_refuses_a_linked_tag_dir() {
        let t = T::new("v238rqlink");
        // リンクの先（一時の場所の外）に、引き取った形の物を置く
        let outside = t.base.join("outside").join("0123456789abcdef");
        fs::create_dir_all(&outside).unwrap();
        fs::write(outside.join("data"), b"KFH\x14o").unwrap();
        fs::write(outside.join(mio::HELD_MARK), b"s1").unwrap();
        fs::create_dir_all(t.io.inbox()).unwrap();
        let link = t.io.inbox().join("0123456789abcdef");
        if !make_link(&outside, &link) {
            eprintln!("V238: リンクを作れない＝この節は飛ばす");
            return;
        }
        assert_eq!(mio::in_requeue(&t.io, "0123456789abcdef").unwrap_err().0, code::OUTSIDE, "名札のフォルダがリンクなら断る");
        assert!(outside.join(mio::HELD_MARK).exists() && !outside.join(mio::RECV_MARK).exists(), "リンクの先の印は動かさない");
        // 対照: リンクでない同じ形の物は戻る
        let tag = mio::in_put(&t.io, "a.kwz", b"KFH\x14a", true).unwrap();
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 1);
        mio::in_requeue(&t.io, &tag).unwrap();
        assert!(t.io.inbox().join(&tag).join(mio::RECV_MARK).exists());
    }

    /// 控えの「受け取った」を見るのは Inbox の直下の物だけ。下のフォルダにある、同じ名前・大きさ・時刻の物は Opened の道で止めない
    #[test]
    fn v238_booked_as_received_looks_only_at_direct_children() {
        let t = T::new("v238direct");
        let docs = t.base.join("Documents");
        let inbox = docs.join("Inbox");
        let sub = inbox.join("sub");
        fs::create_dir_all(&sub).unwrap();
        let book = t.base.join("config").join("inbox-skipped.json");
        fs::create_dir_all(book.parent().unwrap()).unwrap();
        let direct = inbox.join("c.kwz");
        let below = sub.join("c.kwz");
        fs::write(&direct, b"KFH\x14c").unwrap();
        fs::write(&below, b"KFH\x14c").unwrap();
        let tm = SystemTime::now() - Duration::from_secs(600);
        for f in [&direct, &below] {
            fs::OpenOptions::new().write(true).open(f).unwrap().set_modified(tm).unwrap();
        }
        let (ma, mb) = (fs::metadata(&direct).unwrap(), fs::metadata(&below).unwrap());
        assert!(ma.len() == mb.len() && ma.modified().unwrap() == mb.modified().unwrap(), "直下の物と下のフォルダの物は、名前・大きさ・時刻が同じ");
        let a = file_identity(&direct).unwrap();
        // 直下の物を「受け取った（消せなかった）」で控える
        inbox_book_add(&book, &direct, &a);
        // 対照: 直下の物は Opened の道で受け取らない
        assert!(!receive_opened(&t.io, "c.kwz", Some(&direct), Some(&docs), Some(&book), copy_of(&direct)), "対照: 直下の控えた物は受け取らない");
        // 下のフォルダの物は、控えに当てない＝受け取る
        assert!(receive_opened(&t.io, "c.kwz", Some(&below), Some(&docs), Some(&book), copy_of(&below)), "下のフォルダの同じ姿の物は止めない");
        assert_eq!(mio::in_take_received(&t.io, SESSION).unwrap().len(), 1);
    }

    /// in_import は取り込みの途中の印を本当に置く（字でなく動きで）: 印のファイルを「書けるが消せない」形にしておくと、
    /// 取り込み（失敗）のあとに、このプロセスの印が中身として残る＝その間の引き取りは渡さない
    #[test]
    fn v238_import_really_puts_the_importing_mark() {
        let t = T::new("v238mark");
        t.ready();
        let tag = mio::in_put(&t.io, "x.bin", b"not a work", true).unwrap();
        let td = t.io.inbox().join(&tag);
        let mark = td.join(mio::IMPORTING_FILE);
        // 前のプロセスの印（古い字）を置いておく
        fs::write(&mark, b"0123456789abcdef").unwrap();
        #[cfg(windows)]
        let hold = {
            use std::os::windows::fs::OpenOptionsExt;
            // 読む・書くは分け合うが、消すのは分け合わない（3＝FILE_SHARE_READ | FILE_SHARE_WRITE）
            fs::OpenOptions::new().read(true).share_mode(3).open(&mark).unwrap()
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            // フォルダを書けない形に（中のファイルの中身は書けるが、消せない）
            fs::set_permissions(&td, fs::Permissions::from_mode(0o555)).unwrap();
        }
        let r = mio::in_import(&t.d, &t.io, &tag, "", "x");
        let after = fs::read_to_string(&mark).ok();
        let taken = mio::in_take_received(&t.io, "s1").unwrap().len();
        #[cfg(windows)]
        drop(hold);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&td, fs::Permissions::from_mode(0o755)).unwrap();
        }
        assert!(r.is_err(), "取り込めない形式なので失敗する");
        let Some(after) = after else {
            eprintln!("V238: 印を消せない形を作れなかった（root など）＝この節は飛ばす");
            return;
        };
        assert_eq!(after, mio::process_mark(), "取り込みの間に、このプロセスの印が置かれた");
        assert_eq!(taken, 0, "印がある間は、引き取りに渡さない");
        // 印が外れれば（取り込みが終わった形）、次の引き取りで出る
        fs::remove_file(&mark).unwrap();
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 1);
    }
}

// =====================================================================================
// ★V238 部A（ビルド 7 の前のレビューの 3 回目の直し）: 2 回入る道を閉じる・戻せなかったら断る／検査の穴
// =====================================================================================
mod v238_review {
    use super::super::ios_io::{file_identity, inbox_book_add, receive_opened, receive_os_inbox};
    use super::*;

    fn copy_of(f: &Path) -> impl FnOnce(&Path) -> i64 + '_ {
        move |tmp: &Path| mio::copy_bounded(f, tmp, mio::WORK_MAX).map(|n| n as i64).unwrap_or(-1)
    }
    /// フォルダの中の物を消せない形にする（Windows: 消すのを分け合わないハンドルを持つ・unix: フォルダを書けない形に）。戻りを drop すると戻る
    struct NoDelete {
        #[cfg(windows)]
        _held: Vec<fs::File>,
        #[cfg(unix)]
        dir: PathBuf,
    }
    impl NoDelete {
        /// `files` は dir の中の今あるファイル。share＝Windows の分け合い方（1＝読むだけ・3＝読む・書く）
        fn on(dir: &Path, files: &[&str], share: u32) -> NoDelete {
            #[cfg(windows)]
            {
                use std::os::windows::fs::OpenOptionsExt;
                NoDelete { _held: files.iter().map(|n| fs::OpenOptions::new().read(true).share_mode(share).open(dir.join(n)).unwrap()).collect() }
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = (files, share);
                fs::set_permissions(dir, fs::Permissions::from_mode(0o555)).unwrap();
                NoDelete { dir: dir.to_path_buf() }
            }
        }
    }
    #[cfg(unix)]
    impl Drop for NoDelete {
        fn drop(&mut self) {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(&self.dir, fs::Permissions::from_mode(0o755));
        }
    }
    fn works_in(album: &Path) -> usize {
        fs::read_dir(album).unwrap().flatten().filter(|e| e.file_name().to_string_lossy().ends_with(".memoanima")).count()
    }

    /// ライブラリへ置けたのに名札ごと消せなかった物は、次の画面にもう出さない（出すと取り込み直して 2 回入る）
    #[test]
    fn v238_placed_but_undeletable_tag_is_not_offered_again() {
        let t = T::new("v238placed");
        t.ready();
        let album = t.album("A");
        let tag = mio::in_put(&t.io, "w.memoanima", &pv6("w"), true).unwrap();
        let td = t.io.inbox().join(&tag);
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 1);
        // 名札ごと消せない形: Windows は中のファイルを消せないハンドルで持つ。unix は、入れないフォルダを中に置く（ほかのファイルは消せる）
        #[cfg(windows)]
        let hold = NoDelete::on(&td, &["data", "meta.json", mio::HELD_MARK], 3);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::create_dir_all(td.join("zz")).unwrap();
            fs::write(td.join("zz").join("x"), b"x").unwrap();
            fs::set_permissions(td.join("zz"), fs::Permissions::from_mode(0o000)).unwrap();
        }
        let r = mio::in_import(&t.d, &t.io, &tag, "A", "w");
        let left = td.exists();
        #[cfg(windows)]
        drop(hold);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(td.join("zz"), fs::Permissions::from_mode(0o755));
        }
        assert_eq!(r.unwrap().placed.len(), 1, "ライブラリへは置けた");
        assert_eq!(works_in(&album), 1);
        if !left {
            eprintln!("V238: 名札ごと消せない形を作れなかった（root など）＝この節は飛ばす");
            return;
        }
        assert!(td.join(mio::PLACED_FILE).exists(), "消せなかった名札には、取り込み終えた印を置く（消す順に頼らない断言）");
        assert!(mio::in_take_received(&t.io, "s2").unwrap().is_empty(), "置けた物は、名札が残っていても次の画面に出さない");
        assert!(mio::in_take_received(&t.io, "s1").unwrap().is_empty());
        if td.join("data").exists() {
            assert!(mio::in_import(&t.d, &t.io, &tag, "A", "w").is_err(), "取り込み終えた印のある物は、もう取り込まない");
        }
        assert_eq!(works_in(&album), 1, "1 回だけ入る");
        // 残った名札は、片付け（24 時間）で消える（受け取りの印が残っていても守らない）
        let far = SystemTime::now() + Duration::from_secs(2 * 24 * 60 * 60);
        assert_eq!(mio::cleanup(&t.io, false, far).unwrap().removed, 1);
    }

    /// 取り込み終えた印（placed）のある物は、受け取りの印が残っていても渡さない・取り込まない・片付けで守らない（印だけを置いて確かめる＝どの OS でも同じ）
    #[test]
    fn v238_placed_mark_ends_the_receipt() {
        let t = T::new("v238pmark");
        t.ready();
        let album = t.album("A");
        let tag = mio::in_put(&t.io, "w.memoanima", &pv6("w"), true).unwrap();
        let td = t.io.inbox().join(&tag);
        fs::write(td.join(mio::PLACED_FILE), b"").unwrap();
        assert!(mio::in_take_received(&t.io, "s1").unwrap().is_empty());
        assert!(td.join(mio::RECV_MARK).exists(), "印は動かさない");
        assert!(mio::in_import(&t.d, &t.io, &tag, "A", "w").is_err(), "もう取り込まない");
        assert_eq!(works_in(&album), 0);
        let far = SystemTime::now() + Duration::from_secs(2 * 24 * 60 * 60);
        assert_eq!(mio::cleanup(&t.io, false, far).unwrap().removed, 1);
    }

    /// 取り込みの途中の印を置けなければ、ライブラリへ置く前にやめる（置けないまま進めると、戻した物を 2 本同時に取り込みうる）
    #[test]
    fn v238_import_stops_when_the_importing_mark_cannot_be_put() {
        let t = T::new("v238nomark");
        t.ready();
        let album = t.album("A");
        let tag = mio::in_put(&t.io, "w.memoanima", &pv6("w"), true).unwrap();
        let td = t.io.inbox().join(&tag);
        fs::create_dir_all(td.join(mio::IMPORTING_FILE)).unwrap(); // 印の場所がフォルダ＝書けない
        assert!(mio::in_import(&t.d, &t.io, &tag, "A", "w").is_err(), "印を置けなければ取り込まない");
        assert_eq!(works_in(&album), 0, "ライブラリへ置いていない");
        assert!(td.join("data").is_file() && td.join(mio::RECV_MARK).exists(), "受け取った物と印はそのまま");
        // 置けるようになれば取り込める
        fs::remove_dir_all(td.join(mio::IMPORTING_FILE)).unwrap();
        assert_eq!(mio::in_import(&t.d, &t.io, &tag, "A", "w").unwrap().placed.len(), 1);
    }

    /// 見回り: 受け取ったのに OS の写しを消せず、控えにも書けなかった物は、受け取りを取り消す（次の見回りが同じ物をもう 1 つ受け取らない）
    #[test]
    fn v238_sweep_undeletable_and_unbookable_is_not_received_twice() {
        let t = T::new("v238unbook");
        let docs = t.base.join("Documents");
        let inbox = docs.join("Inbox");
        fs::create_dir_all(&inbox).unwrap();
        let book = t.base.join("config").join("inbox-skipped.json");
        fs::create_dir_all(&book).unwrap(); // 控えの場所がフォルダ＝書けない
        let f = inbox.join("c.kwz");
        fs::write(&f, b"KFH\x14c").unwrap();
        let later = SystemTime::now() + Duration::from_secs(60);
        let hold = NoDelete::on(&inbox, &["c.kwz"], 1);
        let s1 = receive_os_inbox(&t.io, &docs, &book, later);
        let s2 = receive_os_inbox(&t.io, &docs, &book, later);
        let waiting = mio::in_take_received(&t.io, SESSION).unwrap().len();
        let left = fs::read_dir(t.io.inbox()).map(|rd| rd.flatten().count()).unwrap_or(0);
        // 控えが書けるようになった（OS の写しはまだ消せない）: 1 回だけ受け取り、次の見回りは控えで止まる
        fs::remove_dir_all(&book).unwrap();
        let s3 = receive_os_inbox(&t.io, &docs, &book, later);
        let s4 = receive_os_inbox(&t.io, &docs, &book, later);
        drop(hold);
        if !f.exists() {
            eprintln!("V238: OS の写しを消せない形を作れなかった（root など）＝この節は飛ばす");
            return;
        }
        assert_eq!((s1.taken, s1.later), (0, 1), "控えが書けない間は受け取らない（次に回す）");
        assert_eq!((s2.taken, s2.later), (0, 1));
        assert_eq!(waiting, 0, "画面に渡さない");
        assert_eq!(left, 0, "一時の場所に名札を残さない");
        assert_eq!(s3.taken, 1, "控えが書ければ受け取る");
        assert_eq!((s4.taken, s4.kept), (0, 1), "次の見回りは控えで止まる");
        assert_eq!(mio::in_take_received(&t.io, SESSION).unwrap().len(), 1, "1 回だけ入る");
    }

    /// Opened の道も同じ: 消せず、控えにも書けなければ受け取らない（OS の写しは残る＝見回りがあとで 1 回だけ受け取る）
    #[test]
    fn v238_opened_undeletable_and_unbookable_is_not_received() {
        let t = T::new("v238unbook2");
        let docs = t.base.join("Documents");
        let inbox = docs.join("Inbox");
        fs::create_dir_all(&inbox).unwrap();
        let book = t.base.join("config").join("inbox-skipped.json");
        fs::create_dir_all(&book).unwrap();
        let f = inbox.join("o.kwz");
        fs::write(&f, b"KFH\x14o").unwrap();
        fs::OpenOptions::new().write(true).open(&f).unwrap().set_modified(SystemTime::now() - Duration::from_secs(600)).unwrap();
        let hold = NoDelete::on(&inbox, &["o.kwz"], 1);
        let got = receive_opened(&t.io, "o.kwz", Some(&f), Some(&docs), Some(&book), copy_of(&f));
        let waiting = mio::in_take_received(&t.io, SESSION).unwrap().len();
        let left = fs::read_dir(t.io.inbox()).map(|rd| rd.flatten().count()).unwrap_or(0);
        fs::remove_dir_all(&book).unwrap();
        let s = receive_os_inbox(&t.io, &docs, &book, SystemTime::now());
        let again = receive_opened(&t.io, "o.kwz", Some(&f), Some(&docs), Some(&book), copy_of(&f));
        drop(hold);
        if !f.exists() {
            eprintln!("V238: OS の写しを消せない形を作れなかった（root など）＝この節は飛ばす");
            return;
        }
        assert!(!got, "控えに書けなければ受け取らない");
        assert_eq!(waiting, 0);
        assert_eq!(left, 0, "一時の場所に名札を残さない");
        assert_eq!(s.taken, 1, "見回りが 1 回だけ受け取る");
        assert!(!again, "そのあとの Opened の道は受け取らない");
        assert_eq!(mio::in_take_received(&t.io, SESSION).unwrap().len(), 1);
    }

    /// 印に戻す: 動かせないときは引き取った印の中身を空にして戻す（同じ画面にもう一度出る）。それもできなければ断る
    #[test]
    fn v238_requeue_falls_back_and_reports_failure() {
        // 動かせないが書ける: 中身を空にする → 同じ画面にもう一度出る
        let t = T::new("v238rqfb");
        let tag = mio::in_put(&t.io, "a.kwz", b"KFH\x14a", true).unwrap();
        let td = t.io.inbox().join(&tag);
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 1);
        let hold = NoDelete::on(&td, &[mio::HELD_MARK], 3);
        let r = mio::in_requeue(&t.io, &tag);
        let moved = td.join(mio::RECV_MARK).exists();
        drop(hold);
        if moved {
            eprintln!("V238: 印を動かせない形を作れなかった（root など）＝この節は飛ばす");
            return;
        }
        assert!(r.is_ok(), "中身を空にできれば戻せた");
        assert_eq!(fs::read_to_string(td.join(mio::HELD_MARK)).unwrap(), "");
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 1, "同じ画面にもう一度出る");
        // 動かせず、書けもしない: 断る（印はそのまま）。あとで戻せば出る
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(td.join(mio::HELD_MARK), fs::Permissions::from_mode(0o444)).unwrap();
        }
        let hold = NoDelete::on(&td, &[mio::HELD_MARK], 1);
        let r = mio::in_requeue(&t.io, &tag);
        drop(hold);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(td.join(mio::HELD_MARK), fs::Permissions::from_mode(0o644)).unwrap();
        }
        assert!(r.is_err(), "戻せなければ断る（画面が次の受け取りの頭でもう一度戻す）");
        assert!(mio::in_take_received(&t.io, "s1").unwrap().is_empty(), "戻せていない間は、同じ画面には出ない");
        mio::in_requeue(&t.io, &tag).unwrap();
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 1);
    }

    /// 印が 2 つともある（戻す途中で止まった）物は、まだ渡していない形にそろえて渡す（どちらへも動かせず出なくなる、を作らない）
    #[test]
    fn v238_both_marks_are_normalized_and_offered() {
        let t = T::new("v238both");
        let tag = mio::in_put(&t.io, "a.kwz", b"KFH\x14a", true).unwrap();
        let td = t.io.inbox().join(&tag);
        fs::write(td.join(mio::HELD_MARK), b"s1").unwrap();
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 1, "同じ画面の印が残っていても、recv があれば渡す");
        assert!(!td.join(mio::RECV_MARK).exists() && td.join(mio::HELD_MARK).exists());
        // 戻す側: recv がもうあるなら held を外すだけ
        fs::write(td.join(mio::RECV_MARK), b"").unwrap();
        mio::in_requeue(&t.io, &tag).unwrap();
        assert!(td.join(mio::RECV_MARK).exists() && !td.join(mio::HELD_MARK).exists());
    }

    /// 検査の穴: 日数の上限は「data の時刻からちょうど 7 日」で外す（1 秒前は外さない）
    #[test]
    fn v238_keep_limit_boundary_is_exactly_seven_days() {
        let t = T::new("v238edge");
        let tag = mio::in_put(&t.io, "e.kwz", b"KFH\x14e", true).unwrap();
        let td = t.io.inbox().join(&tag);
        fs::OpenOptions::new().write(true).open(td.join("data")).unwrap().set_modified(SystemTime::now() - Duration::from_secs(3600)).unwrap();
        let born = fs::metadata(td.join("data")).unwrap().modified().unwrap();
        // 回数の上限を越えるまで出す
        for i in 1..=mio::RECV_SHOW_MAX {
            assert_eq!(mio::in_take_received_at(&t.io, &format!("s{i}"), born).unwrap().len(), 1);
            mio::in_requeue(&t.io, &tag).unwrap();
        }
        let just_before = born + mio::RECV_KEEP - Duration::from_secs(1);
        assert_eq!(mio::in_take_received_at(&t.io, "b", just_before).unwrap().len(), 1, "7 日の 1 秒前は出る");
        mio::in_requeue(&t.io, &tag).unwrap();
        assert!(mio::in_take_received_at(&t.io, "c", born + mio::RECV_KEEP).unwrap().is_empty(), "ちょうど 7 日で外す");
        assert!(!td.join(mio::RECV_MARK).exists() && !td.join(mio::HELD_MARK).exists());
    }

    /// 検査の穴: 控えの「受け取った」は変更の時刻も比べる（同じ名前・同じ大きさでも、時刻が違えば別の物＝Opened の道は受け取る）
    #[test]
    fn v238_booked_as_received_compares_the_time() {
        let t = T::new("v238mtime");
        let docs = t.base.join("Documents");
        let inbox = docs.join("Inbox");
        fs::create_dir_all(&inbox).unwrap();
        let book = t.base.join("config").join("inbox-skipped.json");
        let f = inbox.join("m.kwz");
        fs::write(&f, b"KFH\x14m").unwrap();
        fs::OpenOptions::new().write(true).open(&f).unwrap().set_modified(SystemTime::now() - Duration::from_secs(900)).unwrap();
        assert!(inbox_book_add(&book, &f, &file_identity(&f).unwrap()), "控えに書けた");
        assert!(!receive_opened(&t.io, "m.kwz", Some(&f), Some(&docs), Some(&book), copy_of(&f)), "対照: 同じ姿の物は受け取らない");
        // 同じ名前・同じ大きさで、時刻だけ違う（中身が替わった）
        fs::write(&f, b"KFH\x14n").unwrap();
        fs::OpenOptions::new().write(true).open(&f).unwrap().set_modified(SystemTime::now() - Duration::from_secs(300)).unwrap();
        assert!(receive_opened(&t.io, "m.kwz", Some(&f), Some(&docs), Some(&book), copy_of(&f)), "時刻が違えば別の物として受け取る");
    }

    /// 検査の穴: 見回りは終わったら走っている印を下ろす（下ろさないと、アプリを開き直すまで次の見回りが走らない）
    #[test]
    fn v238_sweep_entry_lowers_the_busy_flag_when_done() {
        use super::super::ios_io::{sweep_entry, SWEEP_STARTED};
        static BUSY: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);
        let t = T::new("v238busy");
        let docs = t.base.join("Documents");
        fs::create_dir_all(docs.join("Inbox")).unwrap();
        for i in 0..2 {
            let r = sweep_entry(&BUSY, Some((t.io.clone(), docs.clone(), t.base.join("book.json"))), |f| f(), |_s| {});
            assert_eq!(r, SWEEP_STARTED, "{i} 回目も走る（前の見回りが終わっていれば）");
        }
    }

    /// 検査の穴: まだ画面に渡していない受け取り（印 recv のまま）も、古くても片付けで消さない
    #[test]
    fn v238_untaken_receipt_survives_cleanup() {
        let t = T::new("v238untaken");
        let tag = mio::in_put(&t.io, "u.kwz", b"KFH\x14u", true).unwrap();
        let far = SystemTime::now() + Duration::from_secs(3 * 24 * 60 * 60);
        assert_eq!(mio::cleanup(&t.io, true, far).unwrap().removed, 0, "渡す前の受け取りも片付けで消さない");
        assert!(t.io.inbox().join(&tag).join("data").is_file());
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 1);
    }
}

// =====================================================================================
// ★V238 部A（2 回目のレビューの直し）: 受け取りは、OS の写しの始末が決まるまで画面に見せない（支度の印 prep）／検査の穴
// =====================================================================================
mod v238_review2 {
    use super::super::ios_io::{receive_opened_with, receive_os_inbox, receive_os_inbox_with, InboxSweepHooks};
    use super::*;

    fn copy_of(f: &Path) -> impl FnOnce(&Path) -> i64 + '_ {
        move |tmp: &Path| mio::copy_bounded(f, tmp, mio::WORK_MAX).map(|n| n as i64).unwrap_or(-1)
    }
    /// 一時の場所の受け取りの名札の数
    fn tags_in(t: &T) -> usize {
        fs::read_dir(t.io.inbox()).map(|rd| rd.flatten().count()).unwrap_or(0)
    }
    fn inbox_with(t: &T, name: &str) -> (PathBuf, PathBuf, PathBuf) {
        let docs = t.base.join("Documents");
        let inbox = docs.join("Inbox");
        fs::create_dir_all(&inbox).unwrap();
        let f = inbox.join(name);
        fs::write(&f, b"KFH\x14z").unwrap();
        fs::OpenOptions::new().write(true).open(&f).unwrap().set_modified(SystemTime::now() - Duration::from_secs(600)).unwrap();
        (docs, f, t.base.join("config").join("inbox-skipped.json"))
    }
    #[cfg(windows)]
    fn hold_no_delete(f: &Path) -> fs::File {
        use std::os::windows::fs::OpenOptionsExt;
        fs::OpenOptions::new().read(true).share_mode(1).open(f).unwrap()
    }

    /// 見回り: OS の写しを消す前（支度の間）は、画面が引き取っても渡さない。終われば 1 回だけ渡す
    #[test]
    fn v238_sweep_does_not_show_the_item_before_the_os_copy_is_settled() {
        let t = T::new("v238stage");
        let (docs, f, book) = inbox_with(&t, "a.kwz");
        let during = std::cell::Cell::new(usize::MAX);
        let yes = |_p: &Path| true;
        let peek = || during.set(mio::in_take_received(&t.io, "s9").unwrap().len());
        let s = receive_os_inbox_with(&t.io, &docs, &book, SystemTime::now(), &InboxSweepHooks { max: mio::WORK_MAX, readable: &yes, after_copy: &|| {}, before_delete: &peek });
        assert_eq!(s.taken, 1);
        assert_eq!(during.get(), 0, "OS の写しを消す前は、画面に渡さない");
        assert!(!f.exists(), "OS の写しは消えた");
        assert_eq!(mio::in_take_received(&t.io, "s9").unwrap().len(), 1, "終われば渡す");
    }

    /// Opened の道も同じ（消す前は渡さない・終われば渡す）
    #[test]
    fn v238_opened_does_not_show_the_item_before_the_os_copy_is_settled() {
        let t = T::new("v238stage2");
        let (docs, f, book) = inbox_with(&t, "b.kwz");
        let during = std::cell::Cell::new(usize::MAX);
        let peek = || during.set(mio::in_take_received(&t.io, "s9").unwrap().len());
        assert!(receive_opened_with(&t.io, "b.kwz", Some(&f), Some(&docs), Some(&book), copy_of(&f), &peek));
        assert_eq!(during.get(), 0, "OS の写しを消す前は、画面に渡さない");
        assert_eq!(mio::in_take_received(&t.io, "s9").unwrap().len(), 1);
        // Inbox の外の物（消す物が無い）も、受け取れたら渡す
        let out = t.base.join("elsewhere.kwz");
        fs::write(&out, b"KFH\x14e").unwrap();
        assert!(receive_opened_with(&t.io, "elsewhere.kwz", Some(&out), Some(&docs), Some(&book), copy_of(&out), &|| {}));
        assert!(out.exists(), "Inbox の外の元のファイルは消さない");
        assert_eq!(mio::in_take_received(&t.io, "s9").unwrap().len(), 1);
    }

    /// 取り消すまでの間に画面が引き取って取り込む、が起きない: 消せず控えにも書けない物は、支度の間に引き取っても出ない・取り消したあと名札が残らない
    #[test]
    fn v238_unsettled_item_cannot_be_taken_and_leaves_nothing() {
        let t = T::new("v238unsettled");
        let (docs, f, book) = inbox_with(&t, "c.kwz");
        fs::create_dir_all(&book).unwrap(); // 控えの場所がフォルダ＝書けない
        #[cfg(windows)]
        let hold = hold_no_delete(&f);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(docs.join("Inbox"), fs::Permissions::from_mode(0o555)).unwrap();
        }
        let during = std::cell::Cell::new(usize::MAX);
        let yes = |_p: &Path| true;
        let peek = || during.set(mio::in_take_received(&t.io, "s9").unwrap().len());
        let s = receive_os_inbox_with(&t.io, &docs, &book, SystemTime::now(), &InboxSweepHooks { max: mio::WORK_MAX, readable: &yes, after_copy: &|| {}, before_delete: &peek });
        let left = tags_in(&t);
        #[cfg(windows)]
        drop(hold);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(docs.join("Inbox"), fs::Permissions::from_mode(0o755)).unwrap();
        }
        if !f.exists() {
            eprintln!("V238: OS の写しを消せない形を作れなかった（root など）＝この節は飛ばす");
            return;
        }
        assert_eq!((s.taken, s.later), (0, 1));
        assert_eq!(during.get(), 0, "支度の間は、画面に渡さない（渡すと、取り消す前に取り込める）");
        assert_eq!(left, 0, "取り消したあと、一時の場所に名札を残さない");
    }

    /// 支度の印の決まり: このプロセスの印は渡さない・片付けで消さない。前のプロセスの印（止められた）は渡す。recv もあれば渡す。見せる（in_publish）と渡る
    #[test]
    fn v238_prep_mark_rules() {
        let t = T::new("v238prep");
        let it = mio::in_put_prep(&t.io, "p.kwz", |tmp| fs::write(tmp, b"KFH\x14p").map_err(|_| super::super::Refusal(code::IO))).unwrap();
        let td = t.io.inbox().join(&it.tag);
        assert_eq!(fs::read_to_string(td.join(mio::PREP_MARK)).unwrap(), mio::process_mark());
        assert!(!td.join(mio::RECV_MARK).exists());
        assert!(mio::in_take_received(&t.io, "s1").unwrap().is_empty(), "支度の途中の物は渡さない");
        let far = SystemTime::now() + Duration::from_secs(3 * 24 * 60 * 60);
        assert_eq!(mio::cleanup(&t.io, true, far).unwrap().removed, 0, "支度の途中の物は片付けで消さない");
        // 見せる
        assert!(mio::in_publish(&t.io, &it.tag));
        assert!(td.join(mio::RECV_MARK).exists() && !td.join(mio::PREP_MARK).exists());
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 1);
        // 前のプロセスの印（支度の途中で止められた）: 次の引き取りで渡す（失わない側）
        let it2 = mio::in_put_prep(&t.io, "q.kwz", |tmp| fs::write(tmp, b"KFH\x14q").map_err(|_| super::super::Refusal(code::IO))).unwrap();
        let td2 = t.io.inbox().join(&it2.tag);
        fs::write(td2.join(mio::PREP_MARK), b"0123456789abcdef").unwrap();
        let got = mio::in_take_received(&t.io, "s1").unwrap();
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].tag, it2.tag);
        assert!(!td2.join(mio::PREP_MARK).exists());
        // 支度の印と recv の両方がある（見せる途中で止まった）: このプロセスの印でも渡す
        let it3 = mio::in_put_prep(&t.io, "r.kwz", |tmp| fs::write(tmp, b"KFH\x14r").map_err(|_| super::super::Refusal(code::IO))).unwrap();
        fs::write(t.io.inbox().join(&it3.tag).join(mio::RECV_MARK), b"").unwrap();
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 1);
    }

    /// 検査の穴（3 回目のレビュー）: 見せられなかった（recv を置けない）ときは、支度の印を外さない（外すと、印が 1 つも無くなり
    /// 受け取った物が出ないまま片付けで消える）。見せられるようになれば、次の起動で渡る
    #[test]
    fn v238_publish_keeps_the_prep_mark_when_recv_cannot_be_put() {
        let t = T::new("v238pubfail");
        let it = mio::in_put_prep(&t.io, "p.kwz", |tmp| fs::write(tmp, b"KFH\x14p").map_err(|_| super::super::Refusal(code::IO))).unwrap();
        let td = t.io.inbox().join(&it.tag);
        fs::create_dir_all(td.join(mio::RECV_MARK)).unwrap(); // recv の場所がフォルダ＝動かせない・書けない
        assert!(!mio::in_publish(&t.io, &it.tag), "見せられなかった");
        assert!(td.join(mio::PREP_MARK).is_file(), "支度の印は残す");
        let far = SystemTime::now() + Duration::from_secs(3 * 24 * 60 * 60);
        assert_eq!(mio::cleanup(&t.io, true, far).unwrap().removed, 0, "片付けで消さない");
        // 見せられるようになった・次の起動（支度の印が前のプロセスの物）: 渡る
        fs::remove_dir_all(td.join(mio::RECV_MARK)).unwrap();
        fs::write(td.join(mio::PREP_MARK), b"0123456789abcdef").unwrap();
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 1);
    }

    /// 支度の印は、書きかけ（空）で見えることが無い: 置き終えた物には一時の名前が残らず、中身はこのプロセスの印。
    /// 一時の名前だけが残った物（印を置く途中で止められた）は、渡さない・片付けで守らない（OS の写しは消す前＝見回りがもう一度受け取る）
    #[test]
    fn v238_prep_mark_is_put_whole_and_a_half_put_one_is_not_a_receipt() {
        let t = T::new("v238preptmp");
        let it = mio::in_put_prep(&t.io, "p.kwz", |tmp| fs::write(tmp, b"KFH\x14p").map_err(|_| super::super::Refusal(code::IO))).unwrap();
        let td = t.io.inbox().join(&it.tag);
        let names: Vec<String> = fs::read_dir(&td).unwrap().flatten().map(|e| e.file_name().to_string_lossy().into_owned()).collect();
        assert!(!names.iter().any(|n| n.ends_with(".tmp")), "一時の名前を残さない: {names:?}");
        assert_eq!(fs::read_to_string(td.join(mio::PREP_MARK)).unwrap(), mio::process_mark());
        // 印を置く途中で止められた形: 一時の名前だけがある
        fs::rename(td.join(mio::PREP_MARK), td.join(format!("{}.tmp", mio::PREP_MARK))).unwrap();
        assert!(mio::in_take_received(&t.io, "s1").unwrap().is_empty(), "印が無い物は渡さない");
        let far = SystemTime::now() + Duration::from_secs(2 * 24 * 60 * 60);
        assert_eq!(mio::cleanup(&t.io, false, far).unwrap().removed, 1, "片付けで消える");
    }

    /// 取り消し: 名札ごと消す。消せなければ、受け取りを終わらせる印を置く（次の起動でも渡さない・片付けで消える）
    #[test]
    fn v238_cancel_ends_the_receipt_even_when_the_tag_cannot_be_removed() {
        let t = T::new("v238cancel");
        // ふつう: 名札ごと消える
        let it = mio::in_put_prep(&t.io, "p.kwz", |tmp| fs::write(tmp, b"KFH\x14p").map_err(|_| super::super::Refusal(code::IO))).unwrap();
        mio::in_cancel(&t.io, &it.tag);
        assert!(!t.io.inbox().join(&it.tag).exists());
        // 消せない形
        let it = mio::in_put_prep(&t.io, "q.kwz", |tmp| fs::write(tmp, b"KFH\x14q").map_err(|_| super::super::Refusal(code::IO))).unwrap();
        let td = t.io.inbox().join(&it.tag);
        #[cfg(windows)]
        let hold: Vec<fs::File> = {
            use std::os::windows::fs::OpenOptionsExt;
            ["data", "meta.json", mio::PREP_MARK].iter().map(|n| fs::OpenOptions::new().read(true).share_mode(3).open(td.join(n)).unwrap()).collect()
        };
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::create_dir_all(td.join("zz")).unwrap();
            fs::write(td.join("zz").join("x"), b"x").unwrap();
            fs::set_permissions(td.join("zz"), fs::Permissions::from_mode(0o000)).unwrap();
        }
        mio::in_cancel(&t.io, &it.tag);
        let left = td.exists();
        let placed = td.join(mio::PLACED_FILE).exists();
        #[cfg(windows)]
        drop(hold);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let _ = fs::set_permissions(td.join("zz"), fs::Permissions::from_mode(0o755));
        }
        if !left {
            eprintln!("V238: 名札ごと消せない形を作れなかった（root など）＝この節は飛ばす");
            return;
        }
        assert!(placed, "消せなかった名札には、受け取りを終わらせる印を置く");
        // 次の起動（支度の印が前のプロセスの物に見える形）でも渡さない
        if td.join(mio::PREP_MARK).exists() {
            fs::write(td.join(mio::PREP_MARK), b"0123456789abcdef").unwrap();
        }
        assert!(mio::in_take_received(&t.io, "s1").unwrap().is_empty());
        let far = SystemTime::now() + Duration::from_secs(2 * 24 * 60 * 60);
        assert_eq!(mio::cleanup(&t.io, false, far).unwrap().removed, 1, "片付けで消える");
    }

    /// 検査の穴: 控えの一時のファイルを書けないときも「書けなかった」と返す（書けたことにすると、受け取ったままになり次の見回りがもう 1 つ受け取る）
    #[test]
    fn v238_book_tmp_write_failure_is_a_failure() {
        let t = T::new("v238booktmp");
        let (docs, f, book) = inbox_with(&t, "d.kwz");
        fs::create_dir_all(book.with_extension("tmp")).unwrap(); // 一時の名前の場所がフォルダ＝書けない
        #[cfg(windows)]
        let hold = hold_no_delete(&f);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(docs.join("Inbox"), fs::Permissions::from_mode(0o555)).unwrap();
        }
        let later = SystemTime::now() + Duration::from_secs(60);
        let s1 = receive_os_inbox(&t.io, &docs, &book, later);
        let s2 = receive_os_inbox(&t.io, &docs, &book, later);
        let left = tags_in(&t);
        #[cfg(windows)]
        drop(hold);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(docs.join("Inbox"), fs::Permissions::from_mode(0o755)).unwrap();
        }
        if !f.exists() {
            eprintln!("V238: OS の写しを消せない形を作れなかった（root など）＝この節は飛ばす");
            return;
        }
        assert_eq!((s1.taken, s1.later, s2.taken, s2.later), (0, 1, 0, 1), "控えが書けない間は受け取らない");
        assert_eq!(left, 0);
        assert!(book.with_extension("tmp").is_dir() && !book.exists(), "一時の名前の場所を控えの名前にしていない");
    }

    /// 検査の穴: 置く前に失敗した取り込み（行き先のアルバムが無い）は、受け取りを終わらせない（中身と印が残り、戻せばもう一度出る）
    #[test]
    fn v238_import_that_placed_nothing_keeps_the_receipt() {
        let t = T::new("v238noplace");
        t.ready();
        let tag = mio::in_put(&t.io, "w.memoanima", &pv6("w"), true).unwrap();
        let td = t.io.inbox().join(&tag);
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 1);
        assert!(mio::in_import(&t.d, &t.io, &tag, "無いアルバム", "w").is_err(), "行き先が無いので失敗する");
        assert!(td.join("data").is_file() && td.join(mio::HELD_MARK).exists() && !td.join(mio::PLACED_FILE).exists(), "中身と印はそのまま・取り込み終えた印は付かない");
        mio::in_requeue(&t.io, &tag).unwrap();
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 1, "戻せばもう一度出る");
        t.album("A");
        assert_eq!(mio::in_import(&t.d, &t.io, &tag, "A", "w").unwrap().placed.len(), 1, "行き先があれば取り込める");
    }
}

/// ★V238b（ビルド 7 の前のレビュー・書き換えても緑のままだった 2 か所）
mod v238b_holes {
    use super::super::ios_io::{file_identity, inbox_book_add, receive_one_detail, receive_opened};
    use super::*;

    fn copy_of(f: &Path) -> impl FnOnce(&Path) -> i64 + '_ {
        move |tmp: &Path| mio::copy_bounded(f, tmp, mio::WORK_MAX).map(|n| n as i64).unwrap_or(-1)
    }
    fn tags_in(t: &T) -> usize {
        fs::read_dir(t.io.inbox()).map(|rd| rd.flatten().count()).unwrap_or(0)
    }
    fn os_copy(docs: &Path, name: &str, body: &[u8]) -> PathBuf {
        let inbox = docs.join("Inbox");
        fs::create_dir_all(&inbox).unwrap();
        let f = inbox.join(name);
        fs::write(&f, body).unwrap();
        fs::OpenOptions::new().write(true).open(&f).unwrap().set_modified(SystemTime::now() - Duration::from_secs(600)).unwrap();
        f
    }

    /// 「受け取った」の控えを足すとき、ほかの名前の控えを消さない（消すと、消せなかった OS の写しを Opened の道がもう 1 回受け取る＝2 件）
    #[test]
    fn v238b_book_add_keeps_the_other_names() {
        let t = T::new("v238bbook");
        let docs = t.base.join("Documents");
        // ★2 回目のレビュー（E）: 大きさも同じにする（大きさの違う物だけ残す書き換えを捕まえる）
        let a = os_copy(&docs, "a.kwz", b"KFH\x14a");
        let b = os_copy(&docs, "b.kwz", b"KFH\x14b");
        assert_eq!(fs::metadata(&a).unwrap().len(), fs::metadata(&b).unwrap().len());
        let book = t.base.join("config").join("inbox-skipped.json");
        assert!(inbox_book_add(&book, &a, &file_identity(&a).unwrap()));
        assert!(inbox_book_add(&book, &b, &file_identity(&b).unwrap()));
        assert!(!receive_opened(&t.io, "a.kwz", Some(&a), Some(&docs), Some(&book), copy_of(&a)), "先に控えた a も残っている＝受け取らない");
        assert!(!receive_opened(&t.io, "b.kwz", Some(&b), Some(&docs), Some(&book), copy_of(&b)), "あとに控えた b も受け取らない");
        assert_eq!(tags_in(&t), 0, "どちらも一時の場所に入っていない");
        assert!(a.exists() && b.exists(), "OS の写しはどちらもそのまま");
    }

    /// 支度の印（prep）を置けなければ、受け取りにしない（一時の場所に残さない・OS の写しを消さない）。
    /// 置けないのを無視すると、印の無い物のまま OS の写しを消してしまい、見せることも次の起動で渡すこともできない＝失う
    #[test]
    fn v238b_prep_mark_that_cannot_be_put_fails_the_receipt_and_keeps_the_os_copy() {
        let t = T::new("v238bprep");
        let docs = t.base.join("Documents");
        let f = os_copy(&docs, "a.kwz", b"KFH\x14z");
        let (ok, id) = receive_one_detail(&t.io, "a.kwz", Some(&f), Some(&docs), |tmp: &Path| {
            let n = mio::copy_bounded(&f, tmp, mio::WORK_MAX).map(|n| n as i64).unwrap_or(-1);
            // 印の置き場を塞ぐ（同じ名前のフォルダ）＝ prep.tmp を prep に置けない
            fs::create_dir(tmp.parent().unwrap().join(mio::PREP_MARK)).unwrap();
            n
        }, &|| {});
        assert!(!ok, "印を置けなければ受け取りにしない");
        assert!(id.is_none());
        assert!(f.exists(), "OS の写しは消さない");
        assert_eq!(tags_in(&t), 0, "一時の場所に残さない");
        assert_eq!(mio::in_take_received(&t.io, "s1").unwrap().len(), 0);
        // 直接の口も同じ（断る）
        let r = mio::in_put_prep(&t.io, "b.kwz", |tmp: &Path| {
            fs::write(tmp, b"KFH\x14b").map_err(|_| super::super::Refusal(code::IO))?;
            fs::create_dir(tmp.parent().unwrap().join(mio::PREP_MARK)).unwrap();
            Ok(())
        });
        assert!(r.is_err(), "in_put_prep も断る");
        assert_eq!(tags_in(&t), 0);
        // ★2 回目のレビュー（F）: 塞いでいるのが普通のファイル（空・中身のある印）でも同じ（相手が普通のファイルなら成功にする書き換えを捕まえる）
        for body in [&b""[..], &b"0123456789abcdef"[..]] {
            let g = os_copy(&docs, "c.kwz", b"KFH\x14c");
            let (ok, id) = receive_one_detail(&t.io, "c.kwz", Some(&g), Some(&docs), |tmp: &Path| {
                let n = mio::copy_bounded(&g, tmp, mio::WORK_MAX).map(|n| n as i64).unwrap_or(-1);
                fs::write(tmp.parent().unwrap().join(mio::PREP_MARK), body).unwrap();
                n
            }, &|| {});
            assert!(!ok && id.is_none(), "印の置き場に普通のファイルがあっても受け取りにしない（{} バイト）", body.len());
            assert!(g.exists(), "OS の写しは消さない");
            assert_eq!(tags_in(&t), 0);
        }
    }
}
