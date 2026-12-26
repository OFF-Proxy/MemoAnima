//! V247b の試験: 切り口の見本・決まりの表・ID の決め方・組み立て・状態・段取り（メモリの偽の預かりと temp のライブラリ 2 つ）。
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Mutex;

use sha2::{Digest, Sha256};

use super::engine::{Clock, Config, End, Engine, Library, Log, Report};
use super::memfake::Mem;
use super::plan::{plan_one, Action, Input, Local};
use super::state::{Base, Entry, Remote};
use super::{assemble, check, chunk, ident, names, state};
use super::transport::{Commit, Transport};

fn sha(b: &[u8]) -> String {
    hex::encode(Sha256::digest(b))
}

static N: AtomicU64 = AtomicU64::new(0);
struct Tmp(PathBuf);
impl Tmp {
    fn new(tag: &str) -> Tmp {
        let p = std::env::temp_dir().join(format!("v247b-{tag}-{}-{}", std::process::id(), N.fetch_add(1, Ordering::SeqCst)));
        let _ = fs::remove_dir_all(&p);
        fs::create_dir_all(&p).unwrap();
        Tmp(p)
    }
}
impl Drop for Tmp {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

// ---------------- 合成の作品 ----------------
struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn below(&mut self, n: u64) -> u64 {
        self.next() % n
    }
}
fn gz(b: &[u8]) -> Vec<u8> {
    let mut e = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
    e.write_all(b).unwrap();
    e.finish().unwrap()
}
const RAW: usize = 320 * 240;

/// PV6 を組む。塊（圧縮した物と、申告する開いた長さ）をコマ 1 つずつが指す
fn pv6_of(work_id: Option<&str>, blobs: &[(Vec<u8>, usize)]) -> Vec<u8> {
    let meta = match work_id {
        Some(id) => format!(r#"{{"workId":"{id}","rev":1}}"#),
        None => "{}".to_string(),
    };
    let (mut body, mut metas, mut frames) = (Vec::new(), Vec::new(), Vec::new());
    for (k, (z, r)) in blobs.iter().enumerate() {
        let mut crc = flate2::Crc::new();
        crc.update(z);
        metas.push(format!(r#"{{"o":{},"n":{},"b":8,"r":{r},"c":{}}}"#, body.len(), z.len(), crc.sum()));
        frames.push(format!(r#"{{"paper":0,"layers":{{"L1":{k}}}}}"#));
        body.extend_from_slice(z);
    }
    let head = format!(r#"{{"magic":"ANIMEMO","version":6,"width":320,"height":240,"meta":{meta},"frames":[{}],"blobs":[{}]}}"#, frames.join(","), metas.join(","));
    pv6_close(&head, &body)
}
fn pv6_close(head: &str, body: &[u8]) -> Vec<u8> {
    let h = gz(head.as_bytes());
    let mut out = h.clone();
    out.extend_from_slice(body);
    out.extend_from_slice(b"AMPV6END");
    out.extend_from_slice(&(h.len() as u32).to_le_bytes());
    out.extend_from_slice(&(body.len() as u32).to_le_bytes());
    out
}

/// 送る前の確かめを通る小さな PV6（ファイルはおよそ `len` バイト）
fn pv6(work_id: Option<&str>, seed: u64, len: usize) -> Vec<u8> {
    // 隣り合う番号が同じ中身にならないように混ぜる（`seed | 1` だと 2 と 3 が同じ列になる）
    let mut r = Rng(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1);
    let blobs: Vec<(Vec<u8>, usize)> = (0..len.div_ceil(RAW).max(1))
        .map(|k| {
            let mut raw: Vec<u8> = (0..len.saturating_sub(k * RAW).min(RAW)).map(|_| (r.next() >> 24) as u8).collect();
            raw.resize(RAW, 0);
            (gz(&raw), RAW)
        })
        .collect();
    pv6_of(work_id, &blobs)
}

/// 塊表の大きさが、足すとあふれる値の PV6（送らない・落ちない）
fn pv6_huge() -> Vec<u8> {
    let blob = gz(&{
        let mut raw = lcg_bytes(9, 4000);
        raw.resize(RAW, 0);
        raw
    });
    let mut crc = flate2::Crc::new();
    crc.update(&blob);
    let head = format!(r#"{{"magic":"ANIMEMO","version":6,"width":320,"height":240,"meta":{{}},"frames":[],"blobs":[{{"o":0,"n":{0},"b":8,"r":{RAW},"c":{1}}},{{"o":{0},"n":18446744073709551615,"b":8,"r":{RAW},"c":0}}]}}"#, blob.len(), crc.sum());
    pv6_close(&head, &blob)
}

/// 形は合っているのに開けない・読めない作品（塊の長さ・CRC・gzip の CRC は合っている）
fn broken_contents() -> Vec<(&'static str, &'static str, Vec<u8>)> {
    let good = gz(&vec![0u8; RAW]);
    let pv5 = |frames: &str| gz(format!(r#"{{"magic":"ANIMEMO","version":5,"width":320,"height":240,"frames":{frames}}}"#).as_bytes());
    let mut garbage = vec![0x1f, 0x8b, 8, 0, 0, 0, 0, 0, 0, 0xff];
    garbage.extend(lcg_bytes(3, 200));
    let mut tail = good.clone();
    tail.extend_from_slice(b"junk");
    vec![
        ("塊が開けない", "pv6", pv6_of(None, &[(garbage, RAW)])),
        ("塊の後ろに余り", "pv6", pv6_of(None, &[(tail, RAW)])),
        ("塊が短く開く", "pv6", pv6_of(None, &[(gz(&vec![0u8; RAW - 1]), RAW)])),
        ("申告の長さが画素の数でない", "pv6", pv6_of(None, &[(gz(&[0u8; 100]), 100)])),
        ("申告の長さだけ違う", "pv6", pv6_of(None, &[(good.clone(), 100)])),
        ("コマが無い塊を指す", "pv6", pv6_close(r#"{"magic":"ANIMEMO","version":6,"width":320,"height":240,"frames":[{"layers":{"L1":0}}],"blobs":[]}"#, b"")),
        ("大きさが違う", "pv6", pv6_close(r#"{"magic":"ANIMEMO","version":6,"width":640,"height":480,"frames":[],"blobs":[]}"#, b"")),
        ("途中で切れた JSON", "pv5", gz(br#"{"magic":"ANIMEMO","version":5,"width":320,"height":240,"frames":["#)),
        ("レイヤーの長さが違う", "pv5", pv5(r#"[{"paper":0,"layers":{"L1":"AAAA"}}]"#)),
        ("base64 でない", "pv5", pv5(r#"[{"paper":0,"layers":{"L1":"@@@@"}}]"#)),
        ("JSON の後ろに余り", "pv5", gz(br#"{"magic":"ANIMEMO","version":5,"width":320,"height":240,"frames":[]}x"#)),
    ]
}

#[test]
fn verify_opens_everything_before_it_says_yes() {
    let t = Tmp::new("verify");
    let p = t.0.join("w");
    for (name, format, bytes) in broken_contents() {
        fs::write(&p, &bytes).unwrap();
        assert!(!check::verify(&p, format).unwrap(), "{name} を通した");
    }
    fs::write(&p, pv6(None, 1, 90_000)).unwrap();
    assert!(check::verify(&p, "pv6").unwrap());
    // 本体の書き手が書いた物は通る
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("scripts").join("fixtures").join("v247b");
    assert!(check::verify(&root.join("small.memoanima"), "pv6").unwrap());
    assert!(check::verify(&root.join("pv5.memoanima"), "pv5").unwrap());
}

fn lcg_bytes(seed: u32, len: usize) -> Vec<u8> {
    let mut x = seed;
    (0..len)
        .map(|_| {
            x = x.wrapping_mul(1_103_515_245).wrapping_add(12345);
            (x >> 16) as u8
        })
        .collect()
}

// ---------------- 切り方 ----------------
#[test]
fn gear_table_is_pinned() {
    let mut all = Vec::new();
    for v in chunk::GEAR {
        all.extend_from_slice(&v.to_le_bytes());
    }
    assert_eq!(sha(&all), GEAR_SHA256);
}
const GEAR_SHA256: &str = "ac0aa76d911cc77c71df189be979503956ab7820ba29db76472ae4ec9be8e965";

#[derive(serde::Deserialize)]
struct Vector {
    name: String,
    #[serde(default)]
    gen: Option<(u32, u64)>,
    #[serde(default)]
    zeros: Option<u64>,
    #[serde(default)]
    file: Option<String>,
    #[serde(default)]
    sample: Option<String>,
    size: u64,
    chunks: u64,
    list_sha256: String,
}

fn list_of(c: &chunk::Chunked) -> String {
    let s: String = c.chunks.iter().map(|x| format!("{}:{}\n", x.len, x.sha)).collect();
    sha(s.as_bytes())
}

#[test]
fn cut_points_match_the_typescript_sample() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("..").join("scripts").join("fixtures");
    let v: Vec<Vector> = serde_json::from_slice(&fs::read(root.join("v247b_vectors.json")).unwrap()).unwrap();
    let samples = std::env::var_os("V247B_SAMPLES").map(PathBuf::from);
    let mut checked = 0;
    for x in &v {
        let t = Tmp::new("vec");
        let path = if let Some((seed, len)) = x.gen {
            let p = t.0.join("gen");
            fs::write(&p, lcg_bytes(seed, len as usize)).unwrap();
            p
        } else if let Some(len) = x.zeros {
            let p = t.0.join("zeros");
            fs::File::create(&p).unwrap().set_len(len).unwrap();
            p
        } else if let Some(f) = &x.file {
            root.join("v247b").join(f)
        } else {
            let Some(dir) = &samples else { continue };
            dir.join(x.sample.as_deref().unwrap())
        };
        let c = chunk::chunk_file(&path).unwrap();
        assert_eq!((c.size, c.chunks.len() as u64), (x.size, x.chunks), "{}", x.name);
        assert_eq!(list_of(&c), x.list_sha256, "{}", x.name);
        checked += 1;
    }
    println!("切り口の見本 {checked}/{} を見た", v.len());
    assert!(checked >= 8);
}

#[test]
fn chunks_cover_the_file_and_have_no_tiny_tail() {
    let t = Tmp::new("cover");
    for (i, len) in [0usize, 1, 15, 16, 17, 16 * 1024, 16 * 1024 + 15, 64 * 1024, 256 * 1024, 256 * 1024 + 15, 700_000].into_iter().enumerate() {
        let p = t.0.join(format!("f{i}"));
        fs::write(&p, lcg_bytes(i as u32 + 7, len)).unwrap();
        let c = chunk::chunk_file(&p).unwrap();
        assert_eq!(c.chunks.iter().map(|x| x.len as u64).sum::<u64>(), len as u64, "len {len}");
        if let Some(last) = c.chunks.last() {
            if c.chunks.len() > 1 {
                assert!(last.len >= 16, "len {len} の終わりが {}", last.len);
            }
        }
        let max = chunk::params(len as u64).max as u32 + 15;
        let min = chunk::params(len as u64).min as u32;
        for (k, x) in c.chunks.iter().enumerate() {
            assert!(x.len <= max);
            if k + 1 < c.chunks.len() {
                assert!(x.len >= min);
            }
        }
    }
    // 最大で切ると終わりが 16 バイト未満になる形（中身が 0 は最大でだけ切れる）
    for (len, want) in [(256 * 1024 + 15, vec![256 * 1024 + 15]), (256 * 1024 + 16, vec![256 * 1024, 16])] {
        let p = t.0.join("z");
        fs::write(&p, vec![0u8; len]).unwrap();
        assert_eq!(chunk::chunk_file(&p).unwrap().chunks.iter().map(|x| x.len as usize).collect::<Vec<_>>(), want, "len {len}");
    }
    assert_eq!(chunk::params(200 * 1024 * 1024).avg, 64 * 1024);
    assert_eq!(chunk::params(200 * 1024 * 1024 + 1), chunk::Params { avg: 256 * 1024, min: 64 * 1024, max: 1024 * 1024 });
}

/// 読むたびに少しずつしか返さない読み手（読みの境目がどこに来ても切り口が同じことを見る）
struct Dribble<R>(R, Rng);
impl<R: std::io::Read> std::io::Read for Dribble<R> {
    fn read(&mut self, b: &mut [u8]) -> std::io::Result<usize> {
        let n = (self.1.below(9000) as usize + 1).min(b.len());
        self.0.read(&mut b[..n])
    }
}
impl<R: std::io::Seek> std::io::Seek for Dribble<R> {
    fn seek(&mut self, p: std::io::SeekFrom) -> std::io::Result<u64> {
        self.0.seek(p)
    }
}

/// V257a: 正しい PV6 の終わりの 16 バイト（トレーラ）は、それだけの塊
#[test]
fn pv6_trailer_is_its_own_chunk() {
    const HEAD: &str = r#"{"magic":"ANIMEMO","version":6,"width":320,"height":240,"frames":[],"blobs":[]}"#;
    let cut = |bytes: &[u8]| chunk::chunk_reader(&mut std::io::Cursor::new(bytes), bytes.len() as u64).unwrap();
    let lens = |c: &chunk::Chunked| c.chunks.iter().map(|x| x.len as usize).collect::<Vec<_>>();
    let h = gz(HEAD.as_bytes()).len();
    let p = chunk::params(0);
    for (k, len) in [0usize, 1, 15, 16, 17, 16 * 1024, 64 * 1024, 256 * 1024 + 15, 256 * 1024 + 16, 700_000].into_iter().enumerate() {
        let bytes = pv6_close(HEAD, &lcg_bytes(k as u32 + 21, len));
        let c = cut(&bytes);
        let l = lens(&c);
        assert_eq!(l.iter().sum::<usize>(), bytes.len(), "body {len}");
        assert_eq!(l[0], h, "body {len}: 頭はヘッダの塊");
        assert_eq!(l[l.len() - 1], 16, "body {len}: 終わりはトレーラだけ");
        assert_eq!(c.chunks[l.len() - 1].sha, sha(&bytes[bytes.len() - 16..]), "body {len}");
        let body = &l[1..l.len() - 1];
        assert_eq!(body.is_empty(), len == 0, "body {len}");
        for (i, n) in body.iter().enumerate() {
            assert!(*n <= p.max + 15, "body {len}");
            if i + 1 < body.len() {
                assert!(*n >= p.min, "body {len}");
            } else if body.len() > 1 {
                assert!(*n >= 16, "body {len}: 中身の終わりが {n}");
            }
        }
        // 読みの境目がどこに来ても同じ
        for seed in 1..4u64 {
            let mut d = Dribble(std::io::Cursor::new(&bytes[..]), Rng(seed * 977 + k as u64));
            assert_eq!(chunk::chunk_reader(&mut d, bytes.len() as u64).unwrap().chunks, c.chunks, "body {len} seed {seed}");
        }
    }
    // 最大でだけ切れる中身（0 の並び）: 16 バイト未満は前へ・16 バイト残れば別の塊。どちらもトレーラは別
    for (len, want) in [(256 * 1024 + 15, vec![h, 256 * 1024 + 15, 16]), (256 * 1024 + 16, vec![h, 256 * 1024, 16, 16]), (0, vec![h, 16]), (1, vec![h, 1, 16])] {
        assert_eq!(lens(&cut(&pv6_close(HEAD, &vec![0u8; len]))), want, "len {len}");
    }
    // ヘッダの長さだけ変わる保存: 中身の塊はそのまま（送り直すのはヘッダとトレーラだけ）
    let body = lcg_bytes(5, 500_000);
    let longer_head = HEAD.replace(r#""frames""#, r#""note":"longer header","frames""#);
    let (a, b) = (cut(&pv6_close(HEAD, &body)), cut(&pv6_close(&longer_head, &body)));
    let old: std::collections::HashSet<&str> = a.chunks.iter().map(|x| x.sha.as_str()).collect();
    let fresh: Vec<usize> = b.chunks.iter().filter(|x| !old.contains(x.sha.as_str())).map(|x| x.len as usize).collect();
    assert_eq!(fresh, vec![gz(longer_head.as_bytes()).len(), 16]);
    // ヘッダを読めない物（トレーラがあっても）は全体を中身で切る（今までどおり）
    let odd = pv6_close(&HEAD.replace(r#""version":6"#, r#""version":7"#), &lcg_bytes(6, 100));
    assert_eq!(lens(&cut(&odd)), vec![odd.len()]);
}

#[test]
fn broken_pv6_header_cuts_the_whole_file() {
    let t = Tmp::new("broken");
    let good = pv6(None, 5, 200_000);
    let header = u32::from_le_bytes(good[good.len() - 8..good.len() - 4].try_into().unwrap()) as usize;
    let p = t.0.join("g");
    fs::write(&p, &good).unwrap();
    let c = chunk::chunk_file(&p).unwrap();
    assert_eq!(c.chunks[0].len as usize, header, "ヘッダは 1 つの塊");
    for mutate in [
        |b: &mut Vec<u8>| b[10] ^= 0xff,                  // ヘッダの gzip を壊す
        |b: &mut Vec<u8>| { let n = b.len(); b[n - 16] = b'X'; }, // トレーラの字
        |b: &mut Vec<u8>| { let n = b.len(); b[n - 8] ^= 1; },     // ヘッダの長さ
    ] {
        let mut b = good.clone();
        mutate(&mut b);
        fs::write(&p, &b).unwrap();
        let c = chunk::chunk_file(&p).unwrap();
        assert_ne!(c.chunks[0].len as usize, header);
        assert_eq!(c.chunks.iter().map(|x| x.len as u64).sum::<u64>(), b.len() as u64);
    }
}

// ---------------- 組み立て ----------------
#[test]
fn assemble_refuses_wrong_content_and_leaves_nothing() {
    let t = Tmp::new("asm");
    let work = pv6(None, 9, 300_000);
    let p = t.0.join("src");
    fs::write(&p, &work).unwrap();
    let c = chunk::chunk_file(&p).unwrap();
    let blobs: Vec<String> = c.chunks.iter().map(|x| x.sha.clone()).collect();
    let by: BTreeMap<String, Vec<u8>> = c.chunks.iter().map(|x| (x.sha.clone(), work[x.offset as usize..x.offset as usize + x.len as usize].to_vec())).collect();
    let dir = t.0.join("tmp");
    let ok = assemble::assemble::<()>(&dir, "a", &assemble::Expected { blobs: &blobs, size: c.size, format: "pv6" }, |h| Ok(by[h].clone())).unwrap();
    assert_eq!(sha(&fs::read(&ok).unwrap()), c.sha);
    assert!(blobs.len() >= 3);
    let cases: Vec<(&str, u64, Box<dyn Fn(&str) -> Result<Vec<u8>, ()>>)> = vec![
        // 頭と終わりの塊は、形の確かめが先に断る。真ん中の塊を差し替える
        ("塊の中身が違う", c.size, Box::new(|h: &str| Ok(if h == blobs[1] { vec![0u8; by[h].len()] } else { by[h].clone() }))),
        ("大きさが違う", c.size + 1, Box::new(|h: &str| Ok(by[h].clone()))),
        ("受け取れない", c.size, Box::new(|h: &str| if h == blobs[1] { Err(()) } else { Ok(by[h].clone()) })),
    ];
    for (name, size, f) in cases {
        let r = assemble::assemble(&dir, "b", &assemble::Expected { blobs: &blobs, size, format: "pv6" }, |h| f(h));
        assert!(r.is_err(), "{name}");
    }
    // トレーラが合わない（pv6 と言っている pv5 の形）
    let other = gz(b"{}");
    let h = sha(&other);
    let r = assemble::assemble::<()>(&dir, "c", &assemble::Expected { blobs: std::slice::from_ref(&h), size: other.len() as u64, format: "pv6" }, |_| Ok(other.clone()));
    assert!(r.is_err());
    let left: Vec<_> = fs::read_dir(&dir).unwrap().flatten().map(|e| e.file_name()).collect();
    assert_eq!(left.len(), 1, "完成品の 1 つだけ: {left:?}");
    fs::write(dir.join("sync-in-zz.part"), b"x").unwrap();
    assert_eq!(assemble::cleanup(&dir), 2);
}

// ---------------- 状態・ID・名前 ----------------
#[test]
fn state_is_dropped_when_unreadable_newer_or_other_account_and_keeps_no_paths() {
    let t = Tmp::new("state");
    let p = state::file_for(&t.0, "u1");
    let (mut s, reset) = state::load(&p, "u1");
    assert!(!reset);
    s.works.insert("a".into(), Entry { album: "A".into(), file: "x.memoanima".into(), ..Entry::default() });
    s.works.insert("b".into(), Entry { album: "..".into(), file: "x".into(), ..Entry::default() });
    // `C:\x` は Windows だけが道（Mac・Linux では名前に使える字）
    let c_file = if cfg!(windows) { "C:\\x" } else { "sub/x" };
    s.works.insert("c".into(), Entry { album: "A".into(), file: c_file.into(), ..Entry::default() });
    s.works.insert("d".into(), Entry { album: "/etc".into(), file: "x".into(), ..Entry::default() });
    s.cursor = Some("9".into());
    state::save(&p, &s).unwrap();
    let (back, reset) = state::load(&p, "u1");
    assert!(!reset);
    assert_eq!(back.works.keys().collect::<Vec<_>>(), vec!["a"]);
    assert_eq!(back.cursor, None, "捨てた項目があれば、初めから読み直す");
    assert!(state::load(&p, "u2").1, "ほかのアカウント");
    let mut newer = s.clone();
    newer.version = state::VERSION + 1;
    state::save(&p, &newer).unwrap();
    assert!(state::load(&p, "u1").1, "新しい版");
    fs::write(&p, b"{broken").unwrap();
    let (e, reset) = state::load(&p, "u1");
    assert!(reset && e.works.is_empty());
}

#[test]
fn ids_come_from_meta_or_content_and_two_copies_get_two() {
    let id = "11111111-2222-4333-8444-555555555555";
    assert!(ident::is_work_id(id));
    assert!(!ident::is_work_id("11111111-2222-5333-8444-555555555555"));
    let d = ident::derived_id(&sha(b"abc"));
    assert!(ident::is_work_id(&d));
    let f = |album: &str, file: &str, s: &str, meta: Option<&str>| ident::Found { album: album.into(), file: file.into(), sha: s.into(), meta_id: meta.map(Into::into), readable: true };
    let mut n = 0;
    let mut rnd = || {
        n += 1;
        ident::uuid_v4_from([n; 16])
    };
    let files = vec![f("A", "a.memoanima", &sha(b"abc"), None), f("B", "a.memoanima", &sha(b"abc"), None), f("C", "c.memoanima", &sha(b"q"), Some(id))];
    let out = ident::assign(&files, &BTreeMap::new(), &mut rnd);
    assert_eq!(out[0], d);
    assert_ne!(out[1], d);
    assert_eq!(out[2], id);
    // 状態に場所を覚えている方がその ID
    let mut works = BTreeMap::new();
    works.insert(d.clone(), Entry { album: "B".into(), file: "a.memoanima".into(), ..Entry::default() });
    let out = ident::assign(&files, &works, &mut rnd);
    assert_eq!(out[1], d);
    assert_ne!(out[0], d);
    assert_eq!(names::safe_name("a/b:c?"), "a_b_c_");
    assert_eq!(names::safe_name("CON"), "CON_");
    assert_eq!(names::safe_name("  .x . "), "_x");
    assert_eq!(names::safe_name("   "), "同期");
}

// ---------------- 決まりの表 ----------------
#[test]
fn every_combination_has_one_action_and_never_overwrites_edits() {
    let base = |rev: u32, s: &str| Base { rev, sha: s.into(), size: 1, format: "pv6".into(), album: "A".into(), title: "t".into(), remote_album: "A".into(), remote_title: "t".into(), ..Base::default() };
    let local = |s: &str, title: &str| Local { album: "A".into(), title: title.into(), sha: s.into(), format: "pv6".into() };
    let remote = |rev: u32, deleted: bool| Remote { rev, deleted, format: "pv6".into(), size: 1, album: "A".into(), title: "t".into(), ..Remote::default() };
    let locals = [None, Some(local("s", "t")), Some(local("x", "t")), Some(local("s", "u"))];
    let bases = [None, Some(base(2, "s"))];
    let remotes = [None, Some(remote(2, false)), Some(remote(3, false)), Some(remote(2, true)), Some(remote(1, false)), Some(remote(1, true))];
    let mut table = Vec::new();
    for l in &locals {
        for b in &bases {
            for r in &remotes {
                for trashed in [false, true] {
                    let i = Input { local: l.clone(), base: b.clone(), remote: r.clone(), trashed, excluded: false };
                    let a = plan_one(&i);
                    // 手元を上書きする手（Download）は、手元が無いか、最後に同期した中身のままのときだけ
                    if a == Action::Download && l.is_some() {
                        assert_eq!(l.as_ref().unwrap().sha, b.as_ref().unwrap().sha, "{i:?}");
                    }
                    // 版が小さくなったサーバーからは、手元を上書きしない・ゴミ箱へ移さない
                    if matches!(a, Action::Download | Action::ToTrash) && l.is_some() {
                        assert!(r.as_ref().unwrap().rev >= b.as_ref().unwrap().rev, "{i:?}");
                    }
                    // ゴミ箱へ移す手も同じ
                    if a == Action::ToTrash {
                        assert_eq!(l.as_ref().unwrap().sha, b.as_ref().unwrap().sha, "{i:?}");
                    }
                    // サーバーの削除を頼むのは、手元に無く、サーバーが最後に同期した版のままのときだけ
                    if let Action::DeleteRemote { base_rev } = a {
                        assert!(l.is_none() && !trashed && b.as_ref().unwrap().rev == base_rev && r.as_ref().unwrap().rev == base_rev, "{i:?}");
                    }
                    table.push((l.clone().map(|x| (x.sha, x.title)), b.is_some(), r.clone().map(|r| (r.rev, r.deleted)), trashed, a));
                }
            }
        }
    }
    let t = |l: Option<(&str, &str)>, b: bool, r: Option<(u32, bool)>, tr: bool| {
        table.iter().find(|x| x.0 == l.map(|(a, c)| (a.to_string(), c.to_string())) && x.1 == b && x.2 == r && x.3 == tr).unwrap().4.clone()
    };
    use Action::*;
    let s = Some(("s", "t"));
    let edited = Some(("x", "t"));
    let renamed = Some(("s", "u"));
    assert_eq!(t(s, false, None, false), Upload { base_rev: 0 });
    assert_eq!(t(s, false, Some((2, false)), false), Reconcile);
    assert_eq!(t(s, false, Some((2, true)), false), Reconcile);
    assert_eq!(t(s, true, None, false), Upload { base_rev: 0 });
    assert_eq!(t(s, true, Some((2, false)), false), Nothing);
    assert_eq!(t(edited, true, Some((2, false)), false), Upload { base_rev: 2 });
    assert_eq!(t(renamed, true, Some((2, false)), false), SendNames { base_rev: 2 });
    assert_eq!(t(s, true, Some((3, false)), false), Download);
    assert_eq!(t(edited, true, Some((3, false)), false), Reconcile);
    assert_eq!(t(s, true, Some((2, true)), false), ToTrash);
    assert_eq!(t(edited, true, Some((2, true)), false), KeepAsNew);
    assert_eq!(t(s, true, Some((2, true)), true), RestoreRemote);
    assert_eq!(t(None, false, Some((2, false)), false), Download);
    assert_eq!(t(None, false, Some((2, true)), false), Nothing);
    assert_eq!(t(None, true, None, false), Forget);
    assert_eq!(t(None, true, Some((2, false)), false), DeleteRemote { base_rev: 2 });
    assert_eq!(t(None, true, Some((3, false)), false), Download);
    assert_eq!(t(None, true, Some((2, false)), true), Download);
    assert_eq!(t(None, true, Some((2, true)), false), MarkTrashed);
    // サーバーの版が小さい
    assert_eq!(t(s, true, Some((1, false)), false), Reconcile);
    assert_eq!(t(edited, true, Some((1, false)), false), Reconcile);
    assert_eq!(t(s, true, Some((1, true)), false), KeepAsNew);
    assert_eq!(t(s, true, Some((1, true)), true), KeepAsNew);
    assert_eq!(t(None, true, Some((1, false)), false), Download);
    assert_eq!(t(None, true, Some((1, true)), false), MarkTrashed);
    // 版は同じで `updated_at` が違う: 比べてから
    let touched = |l: Option<Local>, r: Remote, trashed: bool| plan_one(&Input { local: l, base: Some(Base { updated_at: "u1".into(), ..base(2, "s") }), remote: Some(Remote { updated_at: "u2".into(), ..r }), trashed, excluded: false });
    assert_eq!(touched(Some(local("s", "t")), remote(2, false), false), Recheck);
    assert_eq!(touched(Some(local("x", "t")), remote(2, false), false), Recheck);
    assert_eq!(touched(Some(local("s", "t")), remote(2, true), false), Recheck);
    assert_eq!(touched(Some(local("s", "t")), remote(2, true), true), Recheck);
    assert_eq!(touched(None, remote(2, false), false), Recheck);
    assert_eq!(touched(None, remote(2, false), true), Download);
    assert_eq!(touched(None, remote(2, true), false), MarkTrashed);
    assert_eq!(touched(Some(local("s", "t")), remote(3, false), false), Download);
    assert_eq!(touched(None, remote(3, false), false), Download);
    // 「消された」の時刻が、覚えている時より前: 消したあとに戻した物を、サーバーが忘れた
    let earlier = |l: Option<Local>, r: Remote| plan_one(&Input { local: l, base: Some(Base { updated_at: "u2".into(), ..base(2, "s") }), remote: Some(Remote { updated_at: "u1".into(), ..r }), trashed: false, excluded: false });
    assert_eq!(earlier(Some(local("s", "t")), remote(2, true)), KeepAsNew);
    assert_eq!(earlier(Some(local("s", "t")), remote(2, false)), Recheck);
    assert_eq!(earlier(None, remote(2, true)), MarkTrashed);
    // 同期しない形式とアルバム
    let kwz = Input { local: Some(Local { format: "other".into(), ..local("s", "t") }), base: None, remote: None, trashed: false, excluded: false };
    assert_eq!(plan_one(&kwz), Unsupported);
    let ex = Input { local: None, base: Some(base(2, "s")), remote: Some(remote(2, false)), trashed: false, excluded: true };
    assert_eq!(plan_one(&ex), Excluded);
}

// ---------------- 段取り ----------------
struct Lib {
    root: PathBuf,
    trash: PathBuf,
    n: u64,
    /// 名前替え・ゴミ箱の直前に、利用者が保存した形（次の 1 回だけ）
    saved_meanwhile: Option<(PathBuf, Vec<u8>)>,
}
impl Lib {
    fn still(&mut self, p: &Path, expect: &str) -> bool {
        if let Some((at, bytes)) = self.saved_meanwhile.take() {
            fs::write(at, bytes).unwrap();
        }
        fs::read(p).is_ok_and(|b| sha(&b) == expect)
    }
    fn free(&self, album: &str, title: &str, ext: &str) -> (PathBuf, String) {
        let dir = self.root.join(album);
        fs::create_dir_all(&dir).unwrap();
        let mut name = format!("{title}.{ext}");
        let mut k = 1;
        while dir.join(&name).exists() {
            k += 1;
            name = format!("{title} ({k}).{ext}");
        }
        (dir.join(&name), name)
    }
}
impl Library for Lib {
    fn root(&self) -> &Path {
        &self.root
    }
    fn place_new(&mut self, album: &str, title: &str, src: &Path) -> Result<(String, String), String> {
        let (p, name) = self.free(album, title, "memoanima");
        fs::copy(src, p).map_err(|e| e.to_string())?;
        Ok((album.into(), name))
    }
    fn replace(&mut self, album: &str, file: &str, src: &Path, expect: &str) -> Result<Option<String>, String> {
        let p = self.root.join(album).join(file);
        let now = fs::read(&p).map_err(|e| e.to_string())?;
        if sha(&now) != expect {
            return Ok(None);
        }
        fs::copy(src, p).map_err(|e| e.to_string())?;
        Ok(Some(file.into()))
    }
    fn rename(&mut self, album: &str, file: &str, new_album: &str, new_title: &str, expect: &str) -> Result<Option<(String, String)>, String> {
        let from = self.root.join(album).join(file);
        if !self.still(&from, expect) {
            return Ok(None);
        }
        if album == new_album && file == format!("{new_title}.memoanima") {
            return Ok(Some((album.into(), file.into())));
        }
        let (to, name) = self.free(new_album, new_title, "memoanima");
        fs::rename(from, to).map_err(|e| e.to_string())?;
        Ok(Some((new_album.into(), name)))
    }
    fn trash(&mut self, album: &str, file: &str, expect: &str) -> Result<bool, String> {
        let from = self.root.join(album).join(file);
        if !self.still(&from, expect) {
            return Ok(false);
        }
        fs::create_dir_all(&self.trash).unwrap();
        self.n += 1;
        fs::rename(from, self.trash.join(format!("{}__{}__{}", self.n, album, file))).map_err(|e| e.to_string())?;
        Ok(true)
    }
}

struct FakeClock {
    t: AtomicU64,
    slept: AtomicU64,
}
impl FakeClock {
    fn advance(&self, s: u64) {
        self.t.fetch_add(s, Ordering::SeqCst);
    }
    fn slept(&self) -> u64 {
        self.slept.load(Ordering::SeqCst)
    }
}
impl Clock for FakeClock {
    fn now(&self) -> u64 {
        self.t.load(Ordering::SeqCst)
    }
    fn sleep(&self, s: u64) {
        self.slept.fetch_add(s, Ordering::SeqCst);
        self.advance(s);
    }
}
#[derive(Default)]
struct Lines(Mutex<Vec<String>>);
impl Log for Lines {
    fn line(&self, kind: &str, n: u64, bytes: u64, code: &str, ms: u64) {
        self.0.lock().unwrap().push(format!("{kind} {n} {bytes} {code} {ms}"));
    }
}

struct Dev {
    lib: Lib,
    state: PathBuf,
    temp: PathBuf,
    /// まとめて消す確かめを済ませたことにする（乱数の列）
    confirm: bool,
}
impl Dev {
    fn new(base: &Path, name: &str) -> Dev {
        let d = base.join(name);
        fs::create_dir_all(d.join("lib")).unwrap();
        Dev { lib: Lib { root: d.join("lib"), trash: d.join("trash"), n: 0, saved_meanwhile: None }, state: d.join("state"), temp: d.join("temp"), confirm: false }
    }
    fn sync(&mut self, t: &Mem, clock: &FakeClock, log: &Lines) -> Report {
        let stop = AtomicBool::new(false);
        let ex = BTreeSet::new();
        let cfg = Config { account: "u1", state_dir: &self.state, temp_dir: &self.temp, excluded: &ex, stop: &stop, max_works: None, confirm_deletes: self.confirm };
        Engine::run(t, &mut self.lib, clock, log, &cfg)
    }
    fn files(&self) -> Vec<PathBuf> {
        let mut out = Vec::new();
        for a in fs::read_dir(&self.lib.root).unwrap().flatten() {
            for e in fs::read_dir(a.path()).unwrap().flatten() {
                if e.file_name().to_string_lossy().ends_with(".memoanima") {
                    out.push(e.path());
                }
            }
        }
        out.sort();
        out
    }
    fn contents(&self) -> Vec<String> {
        let mut v: Vec<String> = self.files().iter().map(|p| sha(&fs::read(p).unwrap())).collect();
        v.sort();
        v
    }
    fn trashed(&self) -> Vec<PathBuf> {
        fs::read_dir(&self.lib.trash).map(|r| r.flatten().map(|e| e.path()).collect()).unwrap_or_default()
    }
    fn put(&self, album: &str, name: &str, bytes: &[u8]) {
        fs::create_dir_all(self.lib.root.join(album)).unwrap();
        fs::write(self.lib.root.join(album).join(format!("{name}.memoanima")), bytes).unwrap();
    }
}

fn clock() -> FakeClock {
    FakeClock { t: AtomicU64::new(1_800_000_000), slept: AtomicU64::new(0) }
}

#[test]
fn two_devices_exchange_and_keep_both_and_logs_have_no_names() {
    let t = Tmp::new("two");
    let (mut a, mut b) = (Dev::new(&t.0, "a"), Dev::new(&t.0, "b"));
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    let id = ident::random_id();
    a.put("ひみつのアルバム", "ないしょの作品", &pv6(Some(&id), 1, 100_000));
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.end, r.uploaded), (End::Done, 1), "{r:?}");
    let r = b.sync(&s, &c, &log);
    assert_eq!(r.downloaded, 1, "{r:?}");
    assert_eq!(a.contents(), b.contents());
    // 何も変えなければ何も送らない
    let puts = s.s.lock().unwrap().puts;
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.uploaded, r.blobs_sent, s.s.lock().unwrap().puts), (0, 0, puts), "{r:?}");
    // 両方で直す → 両方残る
    a.put("ひみつのアルバム", "ないしょの作品", &pv6(Some(&id), 2, 100_000));
    let bp = b.files()[0].clone();
    fs::write(&bp, pv6(Some(&id), 3, 100_000)).unwrap();
    a.sync(&s, &c, &log);
    let r = b.sync(&s, &c, &log);
    assert_eq!(r.kept_both, 1, "{r:?}");
    a.sync(&s, &c, &log);
    b.sync(&s, &c, &log);
    assert_eq!(a.contents(), b.contents());
    assert_eq!(a.contents().len(), 2);
    let text = log.0.lock().unwrap().join("\n");
    for bad in ["ひみつ", "ないしょ", "memoanima", &id, "\\", "/"] {
        assert!(!text.contains(bad), "記録に {bad}");
    }
    assert!(!text.split_whitespace().any(|w| w.len() >= 40), "記録にハッシュのような字");
}

#[test]
fn errors_wait_stop_and_resume() {
    let t = Tmp::new("err");
    let mut a = Dev::new(&t.0, "a");
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    a.put("A", "one", &pv6(None, 11, 50_000));
    s.fail.lock().unwrap().push(("busy", 60));
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.end, r.uploaded, c.slept()), (End::Done, 1, 60), "{r:?}");
    a.put("A", "two", &pv6(None, 12, 50_000));
    s.fail.lock().unwrap().push(("invalid_token", 0));
    assert_eq!(a.sync(&s, &c, &log).end, End::NeedsLogin);
    s.fail.lock().unwrap().push(("404", 0));
    assert_eq!(a.sync(&s, &c, &log).end, End::Resting);
    for _ in 0..10 {
        s.fail.lock().unwrap().push(("net", 0));
    }
    let slept = c.slept();
    assert_eq!(a.sync(&s, &c, &log).end, End::Offline);
    assert_eq!(c.slept() - slept, 1 + 2 + 4 + 8 + 16);
    s.fail.lock().unwrap().clear();
    // 上限: その作品だけ印・手元は変わらない・ほかは進む
    s.s.lock().unwrap().quota = 80_000;
    a.put("A", "big", &pv6(None, 13, 100_000));
    let before = a.contents();
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.quota_blocked >= 1, a.contents()), (true, before.clone()), "{r:?}");
    s.s.lock().unwrap().quota = 1 << 30;
    let r = a.sync(&s, &c, &log);
    assert_eq!(r.uploaded, 2, "{r:?}");
    // daily_limit: 次の 0 時まで送らない
    a.put("A", "three", &pv6(None, 14, 50_000));
    // 覚えていた続きの字が使えない: 初めから読み直す
    s.fail.lock().unwrap().push(("invalid_request", 0));
    assert_eq!(a.sync(&s, &c, &log).end, End::Done);
    // 預かりの返事の字は、そのまま記録に書かない
    s.fail.lock().unwrap().push(("secret/name", 0));
    a.sync(&s, &c, &log);
    s.fail.lock().unwrap().push(("secret_album", 0));
    a.sync(&s, &c, &log);
    assert!(!log.0.lock().unwrap().iter().any(|l| l.contains("secret")), "記録に返事の字が出た");
    a.put("A", "three", &pv6(None, 15, 50_000));
    s.fail.lock().unwrap().push(("daily_limit", 1000));
    a.sync(&s, &c, &log);
    s.fail.lock().unwrap().clear();
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.uploaded, r.daily_limited >= 1), (0, true), "{r:?}");
    c.advance(2000);
    assert_eq!(a.sync(&s, &c, &log).uploaded, 1);
}

#[test]
fn delete_trash_restore_across_devices_and_state_loss_adds_nothing() {
    let t = Tmp::new("trash");
    let (mut a, mut b) = (Dev::new(&t.0, "a"), Dev::new(&t.0, "b"));
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    let id = ident::random_id();
    a.put("A", "w", &pv6(Some(&id), 21, 60_000));
    a.put("A", "noid", &pv6(None, 22, 60_000));
    a.put("B", "noid copy", &pv6(None, 22, 60_000));
    a.sync(&s, &c, &log);
    b.sync(&s, &c, &log);
    assert_eq!(a.contents(), b.contents());
    // 状態を消しても増えも減りもしない（写しの番号を失っても、同じ中身を重ねない）
    let count = s.contents().len();
    fs::remove_dir_all(&a.state).unwrap();
    let r = a.sync(&s, &c, &log);
    assert_eq!((s.contents().len(), r.uploaded, r.downloaded, a.contents().len()), (count, 0, 0, 3), "{r:?}");
    // A で消す → B はゴミ箱へ・B で戻す → A に戻る
    fs::remove_file(a.lib.root.join("A").join("w.memoanima")).unwrap();
    assert_eq!(a.sync(&s, &c, &log).deleted_remote, 1);
    assert_eq!(b.sync(&s, &c, &log).trashed, 1);
    let tr = b.trashed()[0].clone();
    fs::rename(&tr, b.lib.root.join("A").join("w.memoanima")).unwrap();
    assert_eq!(b.sync(&s, &c, &log).restored, 1);
    a.sync(&s, &c, &log);
    assert_eq!(a.contents(), b.contents());
    // B が直していたら消さない
    let p = a.files().into_iter().find(|p| p.ends_with("w.memoanima")).unwrap();
    fs::remove_file(p).unwrap();
    let pb = b.files().into_iter().find(|p| p.ends_with("w.memoanima")).unwrap();
    let edited = pv6(Some(&id), 23, 60_000);
    fs::write(&pb, &edited).unwrap();
    a.sync(&s, &c, &log);
    b.sync(&s, &c, &log);
    a.sync(&s, &c, &log);
    b.sync(&s, &c, &log);
    assert!(b.contents().contains(&sha(&edited)) && a.contents().contains(&sha(&edited)));
}

#[test]
fn a_renamed_work_does_not_take_over_a_deleted_ones_place() {
    // ID の無い作品 A を消して、別の作品 C を A の場所へ名前を変えた: C は C のまま・A はゴミ箱に残る
    let t = Tmp::new("takeover");
    let (mut a, mut b) = (Dev::new(&t.0, "a"), Dev::new(&t.0, "b"));
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    a.put("A", "x", &pv6(None, 41, 60_000));
    a.put("B", "y", &pv6(None, 42, 60_000));
    a.sync(&s, &c, &log);
    b.sync(&s, &c, &log);
    let gone = sha(&pv6(None, 41, 60_000));
    fs::remove_file(a.lib.root.join("A").join("x.memoanima")).unwrap();
    fs::rename(a.lib.root.join("B").join("y.memoanima"), a.lib.root.join("A").join("x.memoanima")).unwrap();
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.uploaded, r.names_sent, r.deleted_remote), (0, 1, 1), "{r:?}");
    assert!(s.contents().iter().any(|(_, h, del)| *del && *h == gone), "消した作品がサーバーのゴミ箱に無い");
    b.sync(&s, &c, &log);
    assert_eq!(a.contents(), b.contents());
    assert!(b.trashed().iter().any(|p| sha(&fs::read(p).unwrap()) == gone), "もう 1 台のゴミ箱に無い");
}

#[test]
fn hidden_and_moved_libraries_never_delete_on_the_server() {
    let t = Tmp::new("moved");
    let (mut a, mut b) = (Dev::new(&t.0, "a"), Dev::new(&t.0, "b"));
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    a.put("A", "w", &pv6(None, 51, 60_000));
    a.put("B", "v", &pv6(None, 52, 60_000));
    a.sync(&s, &c, &log);
    // 点で始まるフォルダへ移した（一覧に出ない）: 消したと読まない
    fs::rename(a.lib.root.join("A"), a.lib.root.join(".A")).unwrap();
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.end, r.deleted_remote, s.contents().iter().filter(|x| x.2).count()), (End::Done, 0, 0), "{r:?}");
    // リンクになったアルバム・作品も同じ（Windows の試験の子はリンクを作れないので、Mac・Linux で見る）
    #[cfg(unix)]
    {
        fs::rename(a.lib.root.join(".A"), t.0.join("outside")).unwrap();
        std::os::unix::fs::symlink(t.0.join("outside"), a.lib.root.join("A")).unwrap();
        let r = a.sync(&s, &c, &log);
        assert_eq!(r.deleted_remote, 0, "{r:?}");
        fs::remove_file(a.lib.root.join("A")).unwrap();
        fs::rename(t.0.join("outside"), a.lib.root.join("A")).unwrap();
    }
    #[cfg(not(unix))]
    fs::rename(a.lib.root.join(".A"), a.lib.root.join("A")).unwrap();
    // 空の別のフォルダに向けた: 削除を頼まず、受け取る
    a.lib.root = t.0.join("a-new");
    fs::create_dir_all(&a.lib.root).unwrap();
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.library_changed, r.deleted_remote, r.downloaded), (true, 0, 2), "{r:?}");
    b.sync(&s, &c, &log);
    // 古い写しに向けた: 新しい版を古い中身で上書きしない（両方残す）
    let newer = pv6(None, 53, 60_000);
    let bp = b.files().into_iter().find(|p| p.ends_with("w.memoanima")).unwrap();
    fs::write(&bp, &newer).unwrap();
    b.sync(&s, &c, &log);
    a.lib.root = t.0.join("a-old");
    a.put("A", "w", &pv6(None, 51, 60_000));
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.library_changed, r.deleted_remote), (true, 0), "{r:?}");
    assert!(a.contents().contains(&sha(&newer)) && a.contents().contains(&sha(&pv6(None, 51, 60_000))), "{r:?}");
    assert!(s.contents().iter().any(|(_, h, _)| *h == sha(&newer)), "サーバーの新しい版が消えた");
}

#[test]
fn swept_blobs_are_resent_and_a_trash_in_between_keeps_the_edit() {
    let t = Tmp::new("sweep");
    let (mut a, mut b) = (Dev::new(&t.0, "a"), Dev::new(&t.0, "b"));
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    let id = ident::random_id();
    a.put("A", "w", &pv6(Some(&id), 31, 200_000));
    // 片付けで塊が消えた: 言われた塊を送ってから同じ commit を送り直す
    s.s.lock().unwrap().sweep_next = true;
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.end, r.uploaded, s.contents().len()), (End::Done, 1, 1), "{r:?}");
    b.sync(&s, &c, &log);
    assert_eq!(a.contents(), b.contents());
    // 直して送る直前に、ほかの端末がゴミ箱へ: 直した絵は新しい作品として残る
    let edited = pv6(Some(&id), 32, 200_000);
    a.put("A", "w", &edited);
    s.s.lock().unwrap().trash_before_commit = true;
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.end, r.conflicts, r.kept_new), (End::Done, 1, 1), "{r:?}");
    assert!(a.contents().contains(&sha(&edited)));
    b.sync(&s, &c, &log);
    assert!(b.contents().contains(&sha(&edited)), "B にも届く");
}

#[test]
fn broken_and_foreign_files_are_not_sent_and_leftovers_are_cleaned() {
    let t = Tmp::new("broken-send");
    let mut a = Dev::new(&t.0, "a");
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    let good = pv6(None, 41, 100_000);
    // 途中で切れた PV6・塊の中身が壊れた PV6（塊表の CRC32 が合わない）・塊表の大きさがあふれる PV6・名前だけの kwz
    let header = u32::from_le_bytes(good[good.len() - 8..good.len() - 4].try_into().unwrap()) as usize;
    let mut bad_crc = good.clone();
    bad_crc[header + 40] ^= 0xff;
    a.put("A", "cut", &good[..good.len() / 2]);
    a.put("A", "crc", &bad_crc);
    let mut kwz = b"KFH ".to_vec();
    kwz.extend(lcg_bytes(3, 5000));
    a.put("A", "kwz", &kwz);
    a.put("A", "huge", &pv6_huge());
    fs::create_dir_all(&a.temp).unwrap();
    fs::write(a.temp.join("sync-in-old.part"), b"x").unwrap();
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.end, r.uploaded, r.unsupported, s.contents().len(), s.s.lock().unwrap().puts), (End::Done, 0, 4, 0, 0), "{r:?}");
    assert!(!a.temp.join("sync-in-old.part").exists(), "起動のときに残りを片付ける");
}

#[test]
fn a_long_offline_device_reads_from_the_start_and_keeps_its_works() {
    // 30 日より長くつながらないあいだに、サーバーで消えて完全に片付けられた作品: 並びに無い＝「サーバーに無い」
    let t = Tmp::new("offline");
    let mut a = Dev::new(&t.0, "a");
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    a.put("A", "w", &pv6(None, 71, 30_000));
    a.sync(&s, &c, &log);
    let id = s.contents()[0].0.clone();
    s.purge(&id);
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.uploaded, s.contents().len()), (0, 0), "{r:?}");
    c.advance(31 * 86400);
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.end, r.uploaded, r.trashed, a.files().len(), s.contents().len()), (End::Done, 1, 0, 1, 1), "{r:?}");
}

#[test]
fn a_broken_or_half_saved_local_file_keeps_the_server_copy() {
    let t = Tmp::new("half");
    let (mut a, mut b) = (Dev::new(&t.0, "a"), Dev::new(&t.0, "b"));
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    let id = ident::random_id();
    let good = pv6(Some(&id), 81, 40_000);
    a.put("A", "w", &good);
    a.put("A", "noid", &pv6(None, 82, 40_000));
    a.sync(&s, &c, &log);
    b.sync(&s, &c, &log);
    let path = a.lib.root.join("A").join("w.memoanima");
    for (name, broken) in [("切れた", good[..good.len() / 2].to_vec()), ("空", Vec::new())] {
        fs::write(&path, &broken).unwrap();
        let r = a.sync(&s, &c, &log);
        assert_eq!((r.deleted_remote, r.uploaded, s.contents().iter().filter(|x| x.2).count()), (0, 0, 0), "{name} {r:?}");
    }
    // 保存の途中で落ちた形（本体が無く控えだけ）も
    fs::remove_file(&path).unwrap();
    fs::write(a.lib.root.join("A").join("w.memoanima.bak"), &good).unwrap();
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.deleted_remote, s.contents().iter().filter(|x| x.2).count()), (0, 0), "{r:?}");
    fs::write(&path, &good).unwrap();
    fs::remove_file(a.lib.root.join("A").join("w.memoanima.bak")).unwrap();
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.deleted_remote, r.uploaded, r.downloaded), (0, 0, 0), "{r:?}");
    let r = b.sync(&s, &c, &log);
    assert_eq!((r.trashed, b.files().len()), (0, 2), "{r:?}");
}

#[test]
fn an_emptied_library_is_held_until_confirmed() {
    let t = Tmp::new("mass");
    let mut a = Dev::new(&t.0, "a");
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    for i in 0..12 {
        a.put("A", &format!("w{i}"), &pv6(None, 90 + i, 20_000));
    }
    a.sync(&s, &c, &log);
    // 12 本のうち 11 本が無くなった: 確かめるまで消さない
    for p in a.files().into_iter().skip(1) {
        fs::remove_file(p).unwrap();
    }
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.end, r.delete_held, r.deleted_remote, s.contents().iter().filter(|x| x.2).count()), (End::Done, 11, 0, 0), "{r:?}");
    a.confirm = true;
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.delete_held, r.deleted_remote), (0, 11), "{r:?}");
    // 空になったライブラリ（2 本以上）も同じ
    a.confirm = false;
    a.put("A", "x", &pv6(None, 120, 20_000));
    a.sync(&s, &c, &log);
    for p in a.files() {
        fs::remove_file(p).unwrap();
    }
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.delete_held, r.deleted_remote), (2, 0), "{r:?}");
}

#[test]
fn a_broken_server_version_is_never_placed() {
    let t = Tmp::new("badremote");
    let mut a = Dev::new(&t.0, "a");
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    let good = pv6(None, 101, 40_000);
    a.put("A", "w", &good);
    a.sync(&s, &c, &log);
    let id = s.contents()[0].0.clone();
    // ほかの端末の不具合: 塊表の CRC32 が合わない版が確定した
    let header = u32::from_le_bytes(good[good.len() - 8..good.len() - 4].try_into().unwrap()) as usize;
    let mut bad = pv6(None, 102, 40_000);
    let h2 = u32::from_le_bytes(bad[bad.len() - 8..bad.len() - 4].try_into().unwrap()) as usize;
    assert!(header > 0);
    bad[h2 + 40] ^= 0xff;
    let h = sha(&bad);
    s.blob_put(&h, &bad).unwrap();
    s.commit(&id, &Commit { base_rev: 1, rev: 2, format: "pv6".into(), blobs: vec![h], size: bad.len() as u64, title: "w".into(), album: "A".into() }).unwrap();
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.downloaded, r.failed), (0, 1), "{r:?}");
    assert_eq!(a.contents(), vec![sha(&good)]);
    let mut rev = 2;
    for (name, format, bytes) in broken_contents() {
        let h = sha(&bytes);
        s.blob_put(&h, &bytes).unwrap();
        s.commit(&id, &Commit { base_rev: rev, rev: rev + 1, format: format.into(), blobs: vec![h], size: bytes.len() as u64, title: "w".into(), album: "A".into() }).unwrap();
        rev += 1;
        let r = a.sync(&s, &c, &log);
        assert_eq!((r.downloaded, r.failed), (0, 1), "{name}: {r:?}");
        assert_eq!(a.contents(), vec![sha(&good)], "{name}");
    }
}

#[test]
fn a_lost_state_after_keeping_both_adds_nothing() {
    let t = Tmp::new("bothlost");
    let (mut a, mut b) = (Dev::new(&t.0, "a"), Dev::new(&t.0, "b"));
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    let id = ident::random_id();
    a.put("A", "w", &pv6(Some(&id), 111, 30_000));
    a.sync(&s, &c, &log);
    b.sync(&s, &c, &log);
    a.put("A", "w", &pv6(Some(&id), 112, 30_000));
    b.put("A", "w", &pv6(Some(&id), 113, 30_000));
    a.sync(&s, &c, &log);
    assert_eq!(b.sync(&s, &c, &log).kept_both, 1);
    a.sync(&s, &c, &log);
    let before = (a.contents(), b.contents(), s.contents().len());
    // アルバムの名前を変えても、中身は番号に付いたまま（写し 2 本は同じ中の ID）
    let server: BTreeSet<(String, String, bool)> = s.contents().into_iter().collect();
    fs::rename(a.lib.root.join("A"), a.lib.root.join("C")).unwrap();
    a.sync(&s, &c, &log);
    assert_eq!(s.contents().into_iter().collect::<BTreeSet<_>>(), server, "サーバーの中身が入れ替わった");
    b.sync(&s, &c, &log);
    // 状態を両方とも失っても、増えも減りもしない
    fs::remove_dir_all(&a.state).unwrap();
    fs::remove_dir_all(&b.state).unwrap();
    for _ in 0..2 {
        a.sync(&s, &c, &log);
        b.sync(&s, &c, &log);
    }
    assert_eq!((a.contents(), b.contents(), s.contents().len()), before);
}

#[test]
fn a_work_deleted_while_its_album_was_excluded_comes_back() {
    let t = Tmp::new("exback");
    let mut a = Dev::new(&t.0, "a");
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    a.put("ひみつ", "w", &pv6(None, 131, 30_000));
    a.put("A", "v", &pv6(None, 132, 30_000));
    a.sync(&s, &c, &log);
    let ex: BTreeSet<String> = ["ひみつ".to_string()].into();
    let stop = AtomicBool::new(false);
    let cfg = Config { account: "u1", state_dir: &a.state, temp_dir: &a.temp, excluded: &ex, stop: &stop, max_works: None, confirm_deletes: false };
    Engine::run(&s, &mut a.lib, &c, &log, &cfg);
    fs::remove_file(a.lib.root.join("ひみつ").join("w.memoanima")).unwrap();
    Engine::run(&s, &mut a.lib, &c, &log, &cfg);
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.deleted_remote, r.downloaded, a.files().len()), (0, 1, 2), "{r:?}");
}

#[test]
fn a_work_purged_from_the_trash_can_be_sent_again() {
    let t = Tmp::new("purged");
    let (mut a, mut b) = (Dev::new(&t.0, "a"), Dev::new(&t.0, "b"));
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    a.put("A", "w", &pv6(None, 141, 30_000));
    a.sync(&s, &c, &log);
    b.sync(&s, &c, &log);
    fs::remove_file(a.lib.root.join("A").join("w.memoanima")).unwrap();
    a.sync(&s, &c, &log);
    assert_eq!(b.sync(&s, &c, &log).trashed, 1);
    let id = s.contents()[0].0.clone();
    s.purge(&id);
    let tr = b.trashed()[0].clone();
    fs::rename(&tr, b.lib.root.join("A").join("w.memoanima")).unwrap();
    let r = b.sync(&s, &c, &log);
    assert_eq!((r.end, r.uploaded, s.contents().len(), s.contents()[0].2), (End::Done, 1, 1, false), "{r:?}");
}

#[test]
fn album_names_that_differ_only_in_case_stay_still() {
    let t = Tmp::new("case");
    let (mut a, mut b) = (Dev::new(&t.0, "a"), Dev::new(&t.0, "b"));
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    a.put("Cats", "w", &pv6(None, 151, 30_000));
    b.put("cats", "v", &pv6(None, 152, 30_000));
    a.sync(&s, &c, &log);
    b.sync(&s, &c, &log);
    a.sync(&s, &c, &log);
    b.sync(&s, &c, &log);
    for d in [&mut a, &mut b] {
        let r = d.sync(&s, &c, &log);
        assert_eq!((r.names_sent, r.uploaded, r.downloaded, r.renamed_local), (0, 0, 0, 0), "{r:?}");
        assert_eq!(d.files().len(), 2);
    }
}

#[test]
fn a_file_that_comes_back_before_the_delete_is_not_deleted() {
    // 読んだあと、削除を頼む前に戻ってきた（ほかの道具が書き戻した）: 今回は消さない
    let t = Tmp::new("back");
    let mut a = Dev::new(&t.0, "a");
    let s = Mem::new();
    let c = clock();
    let (up, del) = ("00000000-0000-4000-8000-000000000000", "ffffffff-ffff-4fff-bfff-ffffffffffff");
    a.put("A", "up", &pv6(Some(up), 161, 30_000));
    let w = pv6(Some(del), 162, 30_000);
    a.put("A", "del", &w);
    a.sync(&s, &c, &Lines::default());
    a.put("A", "up", &pv6(Some(up), 163, 30_000));
    let p = a.lib.root.join("A").join("del.memoanima");
    fs::remove_file(&p).unwrap();
    struct Back(PathBuf, Vec<u8>);
    impl Log for Back {
        fn line(&self, kind: &str, _: u64, _: u64, _: &str, _: u64) {
            // 番号の順で先の作品を送った直後に戻る
            if kind == "commit" {
                fs::write(&self.0, &self.1).unwrap();
            }
        }
    }
    let log = Back(p, w);
    let stop = AtomicBool::new(false);
    let ex = BTreeSet::new();
    let cfg = Config { account: "u1", state_dir: &a.state, temp_dir: &a.temp, excluded: &ex, stop: &stop, max_works: None, confirm_deletes: false };
    let r = Engine::run(&s, &mut a.lib, &c, &log, &cfg);
    assert_eq!((r.uploaded, r.deleted_remote), (1, 0), "{r:?}");
}

#[test]
fn a_save_just_before_a_move_is_left_where_it_is() {
    let t = Tmp::new("meanwhile");
    let (mut a, mut b) = (Dev::new(&t.0, "a"), Dev::new(&t.0, "b"));
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    let id = ident::random_id();
    a.put("A", "w", &pv6(Some(&id), 171, 30_000));
    a.sync(&s, &c, &log);
    b.sync(&s, &c, &log);
    // サーバーで名前が替わり、B が受け取る直前に B で保存した
    fs::rename(a.lib.root.join("A").join("w.memoanima"), a.lib.root.join("A").join("y.memoanima")).unwrap();
    a.sync(&s, &c, &log);
    let mine = pv6(Some(&id), 172, 30_000);
    b.lib.saved_meanwhile = Some((b.lib.root.join("A").join("w.memoanima"), mine.clone()));
    let r = b.sync(&s, &c, &log);
    assert_eq!(r.renamed_local, 0, "{r:?}");
    assert!(b.contents().contains(&sha(&mine)), "保存した物が残っていない");
    b.sync(&s, &c, &log);
    a.sync(&s, &c, &log);
    assert!(a.contents().contains(&sha(&mine)) && a.contents().len() == 2);
    // サーバーで消され、A が受け取る直前に A で保存した: ゴミ箱へ移さない
    let gone = a.lib.root.join("A").join("y.memoanima");
    fs::remove_file(b.files().iter().find(|p| fs::read(p).unwrap() != mine).unwrap()).unwrap();
    b.sync(&s, &c, &log);
    let later = pv6(Some(&id), 173, 30_000);
    let at = a.files().into_iter().find(|p| fs::read(p).unwrap() != mine).unwrap_or(gone);
    a.lib.saved_meanwhile = Some((at, later.clone()));
    let r = a.sync(&s, &c, &log);
    assert_eq!(r.trashed, 0, "{r:?}");
    assert!(a.contents().contains(&sha(&later)));
    a.sync(&s, &c, &log);
    b.sync(&s, &c, &log);
    assert!(b.contents().contains(&sha(&later)), "保存した物がほかの端末に届いていない");
}

#[test]
fn a_work_moved_into_an_excluded_album_elsewhere_stays() {
    let t = Tmp::new("exthere");
    let (mut a, mut b) = (Dev::new(&t.0, "a"), Dev::new(&t.0, "b"));
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    a.put("A", "w", &pv6(None, 181, 30_000));
    a.sync(&s, &c, &log);
    b.sync(&s, &c, &log);
    fs::create_dir_all(a.lib.root.join("ひみつ")).unwrap();
    fs::rename(a.lib.root.join("A").join("w.memoanima"), a.lib.root.join("ひみつ").join("w.memoanima")).unwrap();
    a.sync(&s, &c, &log);
    let before = b.contents();
    let ex: BTreeSet<String> = ["ひみつ".to_string()].into();
    let stop = AtomicBool::new(false);
    let cfg = Config { account: "u1", state_dir: &b.state, temp_dir: &b.temp, excluded: &ex, stop: &stop, max_works: None, confirm_deletes: false };
    let r = Engine::run(&s, &mut b.lib, &c, &log, &cfg);
    assert_eq!((r.renamed_local, r.downloaded, r.excluded), (0, 0, 1), "{r:?}");
    assert!(!b.lib.root.join("ひみつ").exists() && b.contents() == before);
}

#[test]
fn stop_flag_and_limit_stop_and_resume() {
    let t = Tmp::new("stop");
    let mut a = Dev::new(&t.0, "a");
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    for i in 0..3 {
        a.put("A", &format!("w{i}"), &pv6(None, 50 + i, 30_000));
    }
    let ex = BTreeSet::new();
    let run = |a: &mut Dev, stop: bool, max: Option<usize>| {
        let stop = AtomicBool::new(stop);
        let cfg = Config { account: "u1", state_dir: &a.state, temp_dir: &a.temp, excluded: &ex, stop: &stop, max_works: max, confirm_deletes: false };
        Engine::run(&s, &mut a.lib, &c, &log, &cfg)
    };
    let r = run(&mut a, true, None);
    assert_eq!((r.end, s.contents().len()), (End::Stopped, 0), "{r:?}");
    let r = run(&mut a, false, Some(2));
    assert_eq!((r.end, r.uploaded, s.contents().len()), (End::Stopped, 2, 2), "{r:?}");
    let puts = s.s.lock().unwrap().puts;
    let r = run(&mut a, false, None);
    assert_eq!((r.end, r.uploaded, s.contents().len()), (End::Done, 1, 3), "{r:?}");
    assert_eq!(s.s.lock().unwrap().puts, puts + r.blobs_sent, "送り終えた塊は送り直さない");
}

/// 決まった種類の頼みが終わった所で、止める印を立てる
struct StopAt<'a>(&'static str, &'a AtomicBool);
impl Log for StopAt<'_> {
    fn line(&self, kind: &str, _: u64, _: u64, _: &str, _: u64) {
        if kind == self.0 {
            self.1.store(true, Ordering::SeqCst);
        }
    }
}

#[test]
fn stop_in_the_middle_does_nothing_more() {
    let t = Tmp::new("stopmid");
    let (mut a, mut b) = (Dev::new(&t.0, "a"), Dev::new(&t.0, "b"));
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    let ex = BTreeSet::new();
    let run = |d: &mut Dev, s: &Mem, kind: &'static str| {
        let stop = AtomicBool::new(false);
        let cfg = Config { account: "u1", state_dir: &d.state, temp_dir: &d.temp, excluded: &ex, stop: &stop, max_works: None, confirm_deletes: false };
        Engine::run(s, &mut d.lib, &c, &StopAt(kind, &stop), &cfg)
    };
    // 受け取りの途中で止めたら、通信の要らない手（ゴミ箱へ）もしない
    a.put("A", "w", &pv6(None, 191, 30_000));
    a.sync(&s, &c, &log);
    b.sync(&s, &c, &log);
    fs::remove_file(a.lib.root.join("A").join("w.memoanima")).unwrap();
    a.sync(&s, &c, &log);
    let r = run(&mut b, &s, "changes");
    assert_eq!((r.end, r.trashed, b.files().len()), (End::Stopped, 0, 1), "{r:?}");
    let r = b.sync(&s, &c, &log);
    assert_eq!((r.trashed, b.files().len()), (1, 0), "{r:?}");
    // 塊を送っている途中で止めたら、確定を頼まない
    let s = Mem::new();
    let mut d = Dev::new(&t.0, "d");
    d.put("A", "big", &pv6(None, 192, 600_000));
    let r = run(&mut d, &s, "put");
    assert_eq!((r.end, r.uploaded, s.contents().len()), (End::Stopped, 0, 0), "{r:?}");
    let r = d.sync(&s, &c, &log);
    assert_eq!((r.uploaded, s.contents().len()), (1, 1), "{r:?}");
}

#[test]
fn excluded_albums_are_left_alone() {
    let t = Tmp::new("excl");
    let (mut a, mut b) = (Dev::new(&t.0, "a"), Dev::new(&t.0, "b"));
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    a.put("ひみつ", "w", &pv6(None, 61, 30_000));
    a.put("A", "v", &pv6(None, 62, 30_000));
    let ex: BTreeSet<String> = ["ひみつ".to_string()].into();
    let stop = AtomicBool::new(false);
    let cfg = Config { account: "u1", state_dir: &a.state, temp_dir: &a.temp, excluded: &ex, stop: &stop, max_works: None, confirm_deletes: false };
    let r = Engine::run(&s, &mut a.lib, &c, &log, &cfg);
    assert_eq!((r.uploaded, r.excluded, s.contents().len()), (1, 1, 1), "{r:?}");
    let r = b.sync(&s, &c, &log);
    assert_eq!((r.downloaded, b.files().len()), (1, 1), "{r:?}");
}

// ---------------- サーバーが前の時点に戻ったとき（V257a 部E） ----------------
/// 決まった種類の頼みが終わった所で、受け口を閉じる
struct CloseAfter<'a>(&'static str, &'a Mem);
impl Log for CloseAfter<'_> {
    fn line(&self, kind: &str, _: u64, _: u64, _: &str, _: u64) {
        if kind == self.0 {
            self.1.closed.store(true, Ordering::SeqCst);
        }
    }
}

fn run_logged(d: &mut Dev, s: &Mem, c: &FakeClock, log: &dyn Log) -> Report {
    let stop = AtomicBool::new(false);
    let ex = BTreeSet::new();
    let cfg = Config { account: "u1", state_dir: &d.state, temp_dir: &d.temp, excluded: &ex, stop: &stop, max_works: None, confirm_deletes: false };
    Engine::run(s, &mut d.lib, c, log, &cfg)
}

fn file(d: &Dev, name: &str) -> PathBuf {
    d.lib.root.join("A").join(format!("{name}.memoanima"))
}
fn read(d: &Dev, name: &str) -> String {
    sha(&fs::read(file(d, name)).unwrap())
}
fn has(v: &[String], b: &[u8]) -> bool {
    v.contains(&sha(b))
}
fn alive(s: &Mem, b: &[u8]) -> bool {
    s.contents().iter().any(|(_, h, del)| !del && *h == sha(b))
}
fn settle(a: &mut Dev, b: &mut Dev, s: &Mem, c: &FakeClock, log: &Lines) {
    for _ in 0..3 {
        a.sync(s, c, log);
        b.sync(s, c, log);
    }
}
/// A と B が同じ作品（w・v1）を持つ
fn pair(tag: &str, v1: &[u8]) -> (Tmp, Dev, Dev, Mem, FakeClock, Lines) {
    let t = Tmp::new(tag);
    let (mut a, mut b) = (Dev::new(&t.0, "a"), Dev::new(&t.0, "b"));
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    a.put("A", "w", v1);
    a.sync(&s, &c, &log);
    b.sync(&s, &c, &log);
    assert_eq!(b.contents(), vec![sha(v1)]);
    (t, a, b, s, c, log)
}

#[test]
fn a_rolled_back_server_never_overwrites_the_newer_picture() {
    let id = ident::random_id();
    let (v1, v2) = (pv6(Some(&id), 201, 40_000), pv6(Some(&id), 202, 40_000));
    let (_t, mut a, mut b, s, c, log) = pair("back1", &v1);
    let p = s.point();
    a.put("A", "w", &v2);
    a.sync(&s, &c, &log);
    b.sync(&s, &c, &log);
    s.rollback(&p);
    let r = b.sync(&s, &c, &log);
    assert_eq!(read(&b, "w"), sha(&v2), "手元の新しい絵を上書きした: {r:?}");
    assert_eq!((r.end, r.kept_both), (End::Done, 1), "{r:?}");
    assert!(has(&b.contents(), &v1), "戻った版が残っていない");
    settle(&mut a, &mut b, &s, &c, &log);
    assert_eq!(a.contents(), b.contents());
    // 2 台とも新しい版と戻った版の 1 つずつ（同じ版を持つ 2 台で、写しが増えない）
    assert_eq!((a.contents().len(), has(&a.contents(), &v1), has(&a.contents(), &v2)), (2, true, true), "{:?}", a.files());
    assert!(alive(&s, &v1) && alive(&s, &v2));
}

#[test]
fn a_rolled_back_server_with_the_same_picture_is_just_adopted() {
    // 名前だけ替えたあとで戻った: 中身は同じ＝同期済み（増えない・手元の名前は動かさない）
    let v1 = pv6(None, 203, 40_000);
    let (_t, mut a, mut b, s, c, log) = pair("back2", &v1);
    let p = s.point();
    fs::rename(file(&a, "w"), file(&a, "y")).unwrap();
    assert_eq!(a.sync(&s, &c, &log).names_sent, 1);
    assert_eq!(b.sync(&s, &c, &log).renamed_local, 1);
    s.rollback(&p);
    let r = b.sync(&s, &c, &log);
    assert_eq!((r.kept_both, r.adopted, r.downloaded, r.renamed_local, file(&b, "y").is_file()), (0, 1, 0, 0, true), "{r:?}");
    settle(&mut a, &mut b, &s, &c, &log);
    assert_eq!((a.contents(), b.contents(), s.contents().len()), (vec![sha(&v1)], vec![sha(&v1)], 1));
}

#[test]
fn a_rolled_back_delete_keeps_the_newer_picture_as_a_new_work() {
    let id = ident::random_id();
    let (v1, v2) = (pv6(Some(&id), 204, 40_000), pv6(Some(&id), 205, 40_000));
    let (_t, mut a, mut b, s, c, log) = pair("back3", &v1);
    fs::remove_file(file(&a, "w")).unwrap();
    a.sync(&s, &c, &log);
    assert_eq!(b.sync(&s, &c, &log).trashed, 1);
    let p = s.point(); // サーバーは版 1・ゴミ箱
    fs::rename(&b.trashed()[0], file(&b, "w")).unwrap();
    assert_eq!(b.sync(&s, &c, &log).restored, 1);
    a.sync(&s, &c, &log);
    b.put("A", "w", &v2);
    b.sync(&s, &c, &log);
    a.sync(&s, &c, &log);
    assert_eq!(read(&a, "w"), sha(&v2));
    s.rollback(&p);
    let trash = a.trashed().len();
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.trashed, a.trashed().len(), r.kept_new), (0, trash, 1), "{r:?}");
    assert_eq!(read(&a, "w"), sha(&v2), "{r:?}");
    assert!(alive(&s, &v2));
    settle(&mut a, &mut b, &s, &c, &log);
    assert!(has(&a.contents(), &v2) && has(&b.contents(), &v2), "{:?} {:?}", a.files(), b.files());
}

/// A と B は版 2（v2）。サーバーを版 1 に戻して、版 1 のままの C が版 2 を別の中身（v3）で確定する
fn diverged(tag: &str) -> (Tmp, Dev, Dev, Dev, Mem, FakeClock, Lines, [Vec<u8>; 3]) {
    let id = ident::random_id();
    let v = [pv6(Some(&id), 211, 40_000), pv6(Some(&id), 212, 40_000), pv6(Some(&id), 213, 40_000)];
    let (t, mut a, mut b, s, clk, log) = pair(tag, &v[0]);
    let mut cc = Dev::new(&t.0, "c");
    cc.sync(&s, &clk, &log);
    let p = s.point();
    a.put("A", "w", &v[1]);
    a.sync(&s, &clk, &log);
    b.sync(&s, &clk, &log);
    s.rollback(&p);
    cc.put("A", "w", &v[2]);
    assert_eq!(cc.sync(&s, &clk, &log).uploaded, 1);
    (t, a, b, cc, s, clk, log, v)
}

#[test]
fn the_same_rev_with_another_picture_keeps_both() {
    let (_t, _a, mut b, mut cc, s, c, log, v) = diverged("same1");
    let r = b.sync(&s, &c, &log);
    assert_eq!((r.end, r.kept_both, read(&b, "w")), (End::Done, 1, sha(&v[1])), "{r:?}");
    assert!(has(&b.contents(), &v[2]), "別の版が届いていない: {r:?}");
    // 直して送っても、別の版を消さない
    b.put("A", "w", &v[0]);
    settle(&mut b, &mut cc, &s, &c, &log);
    assert!(alive(&s, &v[2]) && has(&cc.contents(), &v[2]), "別の版が失われた");
    assert_eq!(b.contents(), cc.contents());
}

#[test]
fn a_delete_after_a_rollback_does_not_delete_another_picture() {
    let (_t, _a, mut b, _cc, s, c, log, v) = diverged("same2");
    fs::remove_file(file(&b, "w")).unwrap();
    let r = b.sync(&s, &c, &log);
    assert_eq!((r.deleted_remote, r.downloaded), (0, 1), "{r:?}");
    assert!(alive(&s, &v[2]), "別の版をゴミ箱へ送った");
    assert!(has(&b.contents(), &v[2]), "{r:?}");
}

#[test]
fn a_trash_of_another_picture_keeps_mine() {
    let (_t, _a, mut b, mut cc, s, c, log, v) = diverged("same3");
    fs::remove_file(file(&cc, "w")).unwrap();
    assert_eq!(cc.sync(&s, &c, &log).deleted_remote, 1);
    let r = b.sync(&s, &c, &log);
    assert_eq!((r.trashed, r.kept_new, read(&b, "w")), (0, 1, sha(&v[1])), "{r:?}");
    assert!(alive(&s, &v[1]));
}

#[test]
fn the_sender_also_notices_another_picture_at_the_same_rev() {
    // 版 2 を送った側（A）も、同じ版の数で中身が別になったのを見分ける
    let (_t, mut a, _b, _cc, s, c, log, v) = diverged("same4");
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.kept_both, read(&a, "w")), (1, sha(&v[1])), "{r:?}");
    assert!(has(&a.contents(), &v[2]) && alive(&s, &v[1]) && alive(&s, &v[2]), "{r:?}");
}

/// 覚えている時刻と塊の並びが、サーバーの今の物と同じ
fn remembers(d: &Dev, s: &Mem, what: &str) {
    let (st, reset) = state::load(&state::file_for(&d.state, "u1"), "u1");
    assert!(!reset);
    let mut works = Vec::new();
    let mut cur = None::<String>;
    loop {
        let page = s.changes(cur.as_deref()).unwrap();
        works.extend(page.works);
        cur = Some(page.cursor);
        if !page.more {
            break;
        }
    }
    let synced: Vec<_> = st.works.iter().filter(|(_, e)| e.base.is_some() && !e.file.is_empty()).collect();
    assert!(!synced.is_empty(), "{what}");
    for (id, e) in synced {
        let b = e.base.as_ref().unwrap();
        let w = works.iter().find(|w| &w.work_id == id).unwrap();
        let blobs = s.manifest(id, None).unwrap().blobs;
        assert_eq!((b.updated_at.as_str(), b.blobs.as_str()), (w.updated_at.as_str(), sha(blobs.join("\n").as_bytes()).as_str()), "{what}");
    }
}

#[test]
fn every_way_of_syncing_remembers_the_server_time_and_blobs() {
    let id = ident::random_id();
    let (v1, v2, v3) = (pv6(Some(&id), 251, 200_000), pv6(Some(&id), 252, 200_000), pv6(Some(&id), 253, 200_000));
    let (_t, mut a, mut b, s, c, log) = pair("remember", &v1);
    remembers(&a, &s, "送った");
    remembers(&b, &s, "受け取った");
    fs::remove_dir_all(&b.state).unwrap();
    b.sync(&s, &c, &log);
    remembers(&b, &s, "付け直した");
    // 同じ中身に戻った（版が小さい・中身は同じ）
    let p = s.point();
    fs::rename(file(&a, "w"), file(&a, "y")).unwrap();
    a.sync(&s, &c, &log);
    s.rollback(&p);
    assert_eq!(a.sync(&s, &c, &log).adopted, 1);
    remembers(&a, &s, "比べて同じ");
    // 両方残す
    a.put("A", "y", &v2);
    a.sync(&s, &c, &log);
    b.put("A", "w", &v3);
    assert_eq!(b.sync(&s, &c, &log).kept_both, 1);
    remembers(&b, &s, "両方残した");
}

#[test]
fn an_emptied_library_is_held_even_when_the_times_changed() {
    let t = Tmp::new("masstime");
    let mut a = Dev::new(&t.0, "a");
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    for i in 0..12 {
        a.put("A", &format!("w{i}"), &pv6(None, 260 + i, 20_000));
    }
    a.sync(&s, &c, &log);
    for (id, _, _) in s.contents() {
        s.touch(&id);
    }
    for p in a.files() {
        fs::remove_file(p).unwrap();
    }
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.end, r.delete_held, r.deleted_remote, s.contents().iter().filter(|x| x.2).count()), (End::Done, 12, 0, 0), "{r:?}");
    a.confirm = true;
    let r = a.sync(&s, &c, &log);
    assert_eq!(r.deleted_remote, 12, "{r:?}");
}

#[test]
fn a_work_gone_from_the_server_is_sent_as_new() {
    for swept in [false, true] {
        let id = ident::random_id();
        let (v1, v2) = (pv6(Some(&id), 221, 200_000), pv6(Some(&id), 222, 200_000));
        let t = Tmp::new("gone");
        let (mut a, mut b) = (Dev::new(&t.0, "a"), Dev::new(&t.0, "b"));
        let s = Mem::new();
        let (c, log) = (clock(), Lines::default());
        let p = s.point(); // 何も無い
        a.put("A", "w", &v1);
        a.sync(&s, &c, &log);
        b.sync(&s, &c, &log);
        s.rollback(&p);
        a.put("A", "w", &v2);
        // 塊の確かめが先に来る形（missing_blobs のあと conflict）
        s.s.lock().unwrap().sweep_next = swept;
        let r = a.sync(&s, &c, &log);
        assert_eq!((r.end, r.uploaded, r.conflicts, r.failed), (End::Done, 1, 1, 0), "{swept} {r:?}");
        assert_eq!(s.contents(), vec![(id.clone(), sha(&v2), false)]);
        // もう 1 台（版 1 の v1）は、同じ番号に別の中身＝両方残す
        let r = b.sync(&s, &c, &log);
        assert_eq!(r.kept_both, 1, "{r:?}");
        assert!(has(&b.contents(), &v1) && has(&b.contents(), &v2));
    }
}

/// ゴミ箱へ移した 1 本を、アプリの「戻す」と同じく元の場所へ
fn untrash(d: &Dev) {
    let from = d.trashed()[0].clone();
    fs::rename(from, file(d, "w")).unwrap();
}

#[test]
fn a_restore_from_the_trash_survives_a_rollback() {
    let v1 = pv6(Some(&ident::random_id()), 271, 100_000);
    let (_t, mut a, mut b, s, c, log) = pair("trashback", &v1);
    fs::remove_file(file(&a, "w")).unwrap();
    assert_eq!(a.sync(&s, &c, &log).deleted_remote, 1);
    assert_eq!(b.sync(&s, &c, &log).trashed, 1);
    let p = s.point();
    untrash(&b);
    assert_eq!(b.sync(&s, &c, &log).restored, 1);
    a.sync(&s, &c, &log);
    assert!(has(&a.contents(), &v1));
    s.rollback(&p);
    let (ra, rb) = (a.sync(&s, &c, &log), b.sync(&s, &c, &log));
    assert_eq!((ra.trashed, rb.trashed), (0, 0), "{ra:?} {rb:?}");
    settle(&mut a, &mut b, &s, &c, &log);
    assert!(has(&a.contents(), &v1) && has(&b.contents(), &v1) && alive(&s, &v1));
}

#[test]
fn a_restore_stopped_right_after_also_survives_a_rollback() {
    let v1 = pv6(Some(&ident::random_id()), 272, 100_000);
    let (_t, mut a, mut b, s, c, log) = pair("trashstop", &v1);
    fs::remove_file(file(&a, "w")).unwrap();
    a.sync(&s, &c, &log);
    b.sync(&s, &c, &log);
    let p = s.point();
    untrash(&b);
    let r = run_logged(&mut b, &s, &c, &CloseAfter("restore", &s));
    assert_eq!((r.restored, r.end), (1, End::Resting), "{r:?}");
    s.closed.store(false, Ordering::SeqCst);
    s.rollback(&p);
    let r = b.sync(&s, &c, &log);
    assert_eq!(r.trashed, 0, "{r:?}");
    assert!(has(&b.contents(), &v1) && alive(&s, &v1), "{r:?}");
}

#[test]
fn a_row_gone_behind_a_cached_change_is_not_asked_for_forever() {
    // サーバーの新しい版を覚えた所で受け口が閉じ、開く前に、作品ができる前の時点へ戻る
    let id = ident::random_id();
    let (v1, v2, v3) = (pv6(Some(&id), 273, 100_000), pv6(Some(&id), 274, 100_000), pv6(Some(&id), 275, 100_000));
    let t = Tmp::new("gonecached");
    let (mut a, mut b, mut d) = (Dev::new(&t.0, "a"), Dev::new(&t.0, "b"), Dev::new(&t.0, "d"));
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    let p = s.point();
    a.put("A", "w", &v1);
    a.sync(&s, &c, &log);
    b.sync(&s, &c, &log);
    b.put("A", "w", &v2);
    b.sync(&s, &c, &log);
    a.put("A", "w", &v3);
    assert_eq!(run_logged(&mut a, &s, &c, &CloseAfter("changes", &s)).end, End::Resting);
    s.closed.store(false, Ordering::SeqCst);
    assert_eq!(run_logged(&mut d, &s, &c, &CloseAfter("changes", &s)).end, End::Resting);
    s.closed.store(false, Ordering::SeqCst);
    s.rollback(&p);
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.failed, r.uploaded), (0, 1), "{r:?}");
    assert!(alive(&s, &v3) && read(&a, "w") == sha(&v3), "{r:?}");
    // 手元に無い端末（受け取る所だった）も、毎回失敗にならない
    s.rollback(&p);
    let r = d.sync(&s, &c, &log);
    assert_eq!((r.failed, r.downloaded, d.files().len()), (0, 0, 0), "{r:?}");
    let r = d.sync(&s, &c, &log);
    assert_eq!((r.failed, r.downloaded), (0, 0), "{r:?}");
}

/// 決まった種類の頼みが終わった所で、次の 1 つの頼みだけを 404 にする（受け口は開いたまま）
struct NotFoundAfter<'a>(&'static str, &'a Mem, AtomicBool);
impl Log for NotFoundAfter<'_> {
    fn line(&self, kind: &str, _: u64, _: u64, _: &str, _: u64) {
        if kind == self.0 && !self.2.swap(true, Ordering::SeqCst) {
            self.1.fail.lock().unwrap().push(("404", 0));
        }
    }
}

#[test]
fn one_404_from_a_gate_that_flapped_is_not_a_missing_work() {
    let v1 = pv6(Some(&ident::random_id()), 276, 100_000);
    let (_t, mut a, mut b, s, c, log) = pair("flap", &v1);
    fs::remove_file(file(&a, "w")).unwrap();
    a.sync(&s, &c, &log);
    b.sync(&s, &c, &log);
    untrash(&b);
    let r = run_logged(&mut b, &s, &c, &NotFoundAfter("changes", &s, AtomicBool::new(false)));
    assert_eq!((r.end, r.restored, r.conflicts, r.failed), (End::Done, 1, 0, 0), "{r:?}");
}

/// 最初の changes のあと（読んで、送る前）に、ほかの端末が同期する
struct WhileSending<'a>(Mutex<Option<&'a mut Dev>>, &'a Mem, &'a FakeClock);
impl Log for WhileSending<'_> {
    fn line(&self, kind: &str, _: u64, _: u64, _: &str, _: u64) {
        if kind == "changes" {
            if let Some(d) = self.0.lock().unwrap().take() {
                d.sync(self.1, self.2, &Lines::default());
            }
        }
    }
}

#[test]
fn a_conflict_from_a_newer_edit_keeps_what_was_synced() {
    // 名前だけ変えて送る途中で、ほかの端末の直しが先に確定した → 写しを増やさず受け取る
    let id = ident::random_id();
    let (v1, v2) = (pv6(Some(&id), 281, 100_000), pv6(Some(&id), 282, 100_000));
    let (_t, mut a, mut b, s, c, _log) = pair("latecommit", &v1);
    fs::rename(file(&a, "w"), file(&a, "y")).unwrap();
    b.put("A", "w", &v2);
    let r = run_logged(&mut a, &s, &c, &WhileSending(Mutex::new(Some(&mut b)), &s, &c));
    assert_eq!((r.conflicts, r.kept_both), (1, 0), "{r:?}");
    assert_eq!(a.contents(), vec![sha(&v2)], "{r:?}");
}

#[test]
fn a_gate_that_closes_before_sending_is_rest() {
    let id = ident::random_id();
    let (v1, v2) = (pv6(Some(&id), 283, 100_000), pv6(Some(&id), 284, 100_000));
    let (_t, mut a, _b, s, c, _log) = pair("closedsend", &v1);
    a.put("A", "w", &v2);
    let r = run_logged(&mut a, &s, &c, &CloseAfter("changes", &s));
    assert_eq!((r.end, r.failed, r.uploaded), (End::Resting, 0, 0), "{r:?}");
}

#[test]
fn a_live_work_gone_from_the_server_is_sent_again() {
    let v1 = pv6(Some(&ident::random_id()), 285, 100_000);
    let (_t, _a, mut b, s, c, _log) = pair("goneclean", &v1);
    let id = s.contents()[0].0.clone();
    s.touch(&id);
    assert_eq!(run_logged(&mut b, &s, &c, &CloseAfter("changes", &s)).end, End::Resting);
    s.closed.store(false, Ordering::SeqCst);
    s.purge(&id);
    let r = b.sync(&s, &c, &Lines::default());
    assert_eq!((r.failed, r.uploaded), (0, 1), "{r:?}");
    assert!(alive(&s, &v1), "{r:?}");
}

#[test]
fn a_new_time_with_the_same_picture_receives_nothing() {
    let v1 = pv6(None, 231, 40_000);
    let (_t, mut a, mut b, s, c, log) = pair("touch", &v1);
    let id = s.contents()[0].0.clone();
    s.touch(&id);
    let n = |log: &Lines| log.0.lock().unwrap().iter().filter(|l| l.starts_with("manifest ") || l.starts_with("get ")).count();
    let before = n(&log);
    let r = b.sync(&s, &c, &log);
    assert_eq!((r.downloaded, r.kept_both, r.adopted, r.uploaded, n(&log) - before), (0, 0, 0, 0, 1), "{r:?}");
    // 覚え直したので、次は何も読まない
    let r = b.sync(&s, &c, &log);
    assert_eq!((r.downloaded, n(&log) - before), (0, 1), "{r:?}");
    assert_eq!(b.contents(), vec![sha(&v1)]);
    // 送った側も同じ
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.downloaded, r.kept_both, r.adopted, n(&log) - before), (0, 0, 0, 2), "{r:?}");
}

#[test]
fn a_gate_that_closes_midway_changes_nothing_on_restore() {
    let v1 = pv6(None, 241, 40_000);
    let (_t, mut a, mut b, s, c, log) = pair("shut1", &v1);
    fs::remove_file(file(&a, "w")).unwrap();
    a.sync(&s, &c, &log);
    assert_eq!(b.sync(&s, &c, &log).trashed, 1);
    fs::rename(&b.trashed()[0], file(&b, "w")).unwrap();
    let r = run_logged(&mut b, &s, &c, &CloseAfter("changes", &s));
    assert_eq!((r.end, r.restored, r.trashed, r.uploaded), (End::Resting, 0, 0, 0), "{r:?}");
    s.closed.store(false, Ordering::SeqCst);
    c.advance(31 * 86400); // 初めから読み直す
    let r = b.sync(&s, &c, &log);
    assert_eq!((r.end, r.restored, r.trashed, b.files().len()), (End::Done, 1, 0, 1), "{r:?}");
}

#[test]
fn a_gate_that_closes_midway_does_not_forget_a_delete() {
    let v1 = pv6(None, 242, 40_000);
    let (_t, mut a, mut b, s, c, log) = pair("shut2", &v1);
    fs::remove_file(file(&a, "w")).unwrap();
    let r = run_logged(&mut a, &s, &c, &CloseAfter("changes", &s));
    assert_eq!((r.end, r.deleted_remote), (End::Resting, 0), "{r:?}");
    s.closed.store(false, Ordering::SeqCst);
    c.advance(31 * 86400);
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.end, r.deleted_remote, r.downloaded, a.files().len()), (End::Done, 1, 0, 0), "{r:?}");
    assert_eq!(b.sync(&s, &c, &log).trashed, 1);
}

#[test]
fn a_closed_gate_is_rest_and_a_missing_work_with_the_gate_open_is_not() {
    // 目録の 404: 受け口が閉じていれば休む
    let v1 = pv6(None, 243, 40_000);
    let v2 = pv6(None, 244, 40_000);
    let (_t, mut a, mut b, s, c, log) = pair("shut3", &v1);
    a.put("A", "w", &v2);
    a.sync(&s, &c, &log);
    let r = run_logged(&mut b, &s, &c, &CloseAfter("changes", &s));
    assert_eq!((r.end, r.failed, b.contents()), (End::Resting, 0, vec![sha(&v1)]), "{r:?}");
    // 開いたら受け取る
    s.closed.store(false, Ordering::SeqCst);
    assert_eq!(b.sync(&s, &c, &log).downloaded, 1);
    // 開いていて行が無い（片付けられた）: 休まない
    fs::remove_file(file(&a, "w")).unwrap();
    s.purge(&s.contents()[0].0.clone());
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.end, a.files().len()), (End::Done, 0), "{r:?}");
    let r = a.sync(&s, &c, &log);
    assert_eq!((r.end, r.failed, r.deleted_remote, s.contents().len()), (End::Done, 0, 0, 0), "{r:?}");
}

#[test]
fn a_purged_row_behind_a_stale_delete_does_not_stick() {
    // ゴミ箱の知らせを読んだあとで、行が片付けられた（目録 404・受け口は開いている）: 今までどおり手元はゴミ箱へ
    let v1 = pv6(None, 245, 40_000);
    let (_t, mut a, mut b, s, c, log) = pair("stale", &v1);
    fs::remove_file(file(&a, "w")).unwrap();
    a.sync(&s, &c, &log);
    let id = s.contents()[0].0.clone();
    let p = s.point();
    let r = run_logged(&mut b, &s, &c, &CloseAfter("changes", &s));
    assert_eq!((r.end, r.trashed), (End::Resting, 0), "{r:?}");
    s.closed.store(false, Ordering::SeqCst);
    s.rollback(&p);
    s.purge(&id);
    let r = b.sync(&s, &c, &log);
    assert_eq!((r.end, r.trashed, r.failed), (End::Done, 1, 0), "{r:?}");
}

#[test]
fn the_fake_refuses_only_real_kwz_and_ppm_heads() {
    let s = Mem::new();
    let mut kwz = vec![0u8; 64];
    kwz[..4].copy_from_slice(b"KFH\x14");
    kwz[4..8].copy_from_slice(&204u32.to_le_bytes());
    let mut ppm = vec![0u8; 64];
    ppm[..4].copy_from_slice(b"PARA");
    ppm[14..16].copy_from_slice(&0x24u16.to_le_bytes());
    let put = |b: &[u8]| s.blob_put(&sha(b), b);
    assert!(put(&kwz).is_err() && put(&ppm).is_err());
    // 欄が合わない・短い: 途中の塊として預かる
    let mut not_kwz = kwz.clone();
    not_kwz[4..8].copy_from_slice(&4097u32.to_le_bytes());
    let mut zero = kwz.clone();
    zero[4..8].copy_from_slice(&0u32.to_le_bytes());
    let mut not_ppm = ppm.clone();
    not_ppm[14] = 0x25;
    for b in [&not_kwz[..], &zero, &not_ppm, &kwz[..15], &ppm[..15]] {
        assert!(put(b).is_ok(), "{:?}", &b[..b.len().min(16)]);
    }
}

#[test]
fn an_old_state_file_without_the_new_fields_is_read() {
    let t = Tmp::new("oldstate");
    let p = state::file_for(&t.0, "u1");
    fs::create_dir_all(&t.0).unwrap();
    let old = r#"{"version":1,"account":"u1","root":"r","cursor":"3","last_sync":1,"daily_until":0,"works":{"id1":{"album":"A","file":"w.memoanima","meta_id":null,
        "base":{"rev":2,"sha":"s","size":1,"format":"pv6","album":"A","title":"w","remote_album":"A","remote_title":"w"},
        "remote":{"rev":2,"deleted":false,"format":"pv6","size":1,"album":"A","title":"w"},"trashed":false,"mark":"synced"}}}"#;
    fs::write(&p, old).unwrap();
    let (st, reset) = state::load(&p, "u1");
    assert!(!reset);
    let e = &st.works["id1"];
    assert_eq!((e.base.as_ref().map(|b| (b.rev, b.updated_at.as_str(), b.blobs.as_str())), e.remote.as_ref().map(|r| r.updated_at.as_str())), (Some((2, "", "")), Some("")));
    // 欄の無い状態は、今までどおりの手
    let i = Input { local: Some(Local { album: "A".into(), title: "w".into(), sha: "s".into(), format: "pv6".into() }), base: e.base.clone(), remote: Some(Remote { updated_at: "u9".into(), ..e.remote.clone().unwrap() }), trashed: false, excluded: false };
    assert_eq!(plan_one(&i), Action::Nothing);
}

#[test]
fn random_histories_never_lose_a_picture() {
    histories(false);
}

/// サーバーを前の時点に戻すことも混ぜる（V257a 部E）
#[test]
fn random_histories_with_rollbacks_never_lose_a_picture() {
    histories(true);
}

fn histories(rollbacks: bool) {
    let runs: u64 = std::env::var("V247B_RUNS").ok().and_then(|v| v.parse().ok()).unwrap_or(3000);
    // 1 本だけ追う: V247B_SEED=2568
    if let Some(seed) = std::env::var("V247B_SEED").ok().and_then(|v| v.parse().ok()) {
        history(seed, rollbacks);
        return;
    }
    // 1 本ずつは独りで閉じている（一時の場所・偽の預かり・時計が別）ので、並べて流す
    let next = AtomicU64::new(0);
    let threads = std::thread::available_parallelism().map_or(4, |n| n.get()).min(12);
    std::thread::scope(|sc| {
        for _ in 0..threads {
            sc.spawn(|| loop {
                let seed = next.fetch_add(1, Ordering::SeqCst);
                if seed >= runs {
                    break;
                }
                history(seed, rollbacks);
            });
        }
    });
}

fn history(seed: u64, rollbacks: bool) {
    let t = Tmp::new("hist");
    let mut point = None;
    let mut rolled = false;
    let mut devs = [Dev::new(&t.0, "a"), Dev::new(&t.0, "b")];
    devs.iter_mut().for_each(|d| d.confirm = true);
    let s = Mem::new();
    let (c, log) = (clock(), Lines::default());
    let mut r = Rng(seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1);
    let albums = ["A", "B"];
    let names = ["x", "y", "z"];
    let mut content = seed * 1000;
    let mut trail = String::new();
    // 利用者が直した順（後の版 → 前の版）
    let mut parent: HashMap<String, String> = HashMap::new();
    // ID の無い作品を消した場所（端末・場所 → その中身）
    let mut gone_at: HashMap<(usize, String), String> = HashMap::new();
    for _ in 0..24 {
        let d = r.below(2) as usize;
        let files = devs[d].files();
        content += 1;
        match r.below(if rollbacks { 12 } else { 10 }) {
            0 => {
                let (al, na) = (albums[r.below(2) as usize], names[r.below(3) as usize]);
                if !devs[d].lib.root.join(al).join(format!("{na}.memoanima")).exists() {
                    let id = (r.below(2) == 0).then(ident::random_id);
                    let new = pv6(id.as_deref(), content, 300);
                    // ID の無い作品を消して、同じ場所に ID の無い作品を置く＝場所で見分けるので「直した」と読む（報告の★）
                    if id.is_none() {
                        if let Some(old) = gone_at.remove(&(d, format!("{al}/{na}"))) {
                            parent.insert(sha(&new), old);
                        }
                    }
                    devs[d].put(al, na, &new);
                    trail.push_str(&format!("{d}+{al}/{na} "));
                }
            }
            1 | 2 if !files.is_empty() => {
                let p = &files[r.below(files.len() as u64) as usize];
                let meta = read_meta(p);
                let old = sha(&fs::read(p).unwrap());
                let new = pv6(meta.as_deref(), content, 300);
                parent.insert(sha(&new), old);
                fs::write(p, new).unwrap();
                trail.push_str(&format!("{d}~{} ", p.file_stem().unwrap().to_string_lossy()));
            }
            3 if !files.is_empty() => {
                let p = files[r.below(files.len() as u64) as usize].clone();
                let (al, na) = (albums[r.below(2) as usize], names[r.below(3) as usize]);
                let to = devs[d].lib.root.join(al).join(format!("{na}.memoanima"));
                if !to.exists() {
                    fs::create_dir_all(to.parent().unwrap()).unwrap();
                    fs::rename(&p, &to).unwrap();
                    trail.push_str(&format!("{d}mv "));
                }
            }
            4 if !files.is_empty() => {
                let p = &files[r.below(files.len() as u64) as usize];
                if read_meta(p).is_none() {
                    let al = p.parent().unwrap().file_name().unwrap().to_string_lossy().to_string();
                    gone_at.insert((d, format!("{al}/{}", p.file_stem().unwrap().to_string_lossy())), sha(&fs::read(p).unwrap()));
                }
                fs::remove_file(p).unwrap();
                trail.push_str(&format!("{d}rm "));
            }
            5 => {
                let tr = devs[d].trashed();
                if !tr.is_empty() {
                    let p = &tr[r.below(tr.len() as u64) as usize];
                    let na = names[r.below(3) as usize];
                    let to = devs[d].lib.root.join("A").join(format!("{na}.memoanima"));
                    if !to.exists() {
                        fs::create_dir_all(to.parent().unwrap()).unwrap();
                        fs::rename(p, to).unwrap();
                        trail.push_str(&format!("{d}untrash "));
                    }
                }
            }
            6 if r.below(4) == 0 => {
                let _ = fs::remove_dir_all(&devs[d].state);
                trail.push_str(&format!("{d}lost-state "));
            }
            7 if r.below(4) == 0 => {
                c.advance(31 * 86400);
                trail.push_str("31d ");
            }
            10 => {
                point = Some(s.point());
                trail.push_str("point ");
            }
            11 if point.is_some() => {
                s.rollback(point.as_ref().unwrap());
                rolled = true;
                trail.push_str("back ");
            }
            _ => {
                sync_checked(&mut devs, d, &s, &c, &log, &parent, &trail, seed);
                trail.push_str(&format!("{d}S "));
            }
        }
    }
    // 落ち着くまで同期する: 両方の端末の絵がそろう
    for _ in 0..4 {
        for d in 0..2 {
            sync_checked(&mut devs, d, &s, &c, &log, &parent, &trail, seed);
        }
    }
    let set = |d: &Dev| d.contents().into_iter().collect::<HashSet<_>>();
    if rolled {
        // サーバーにある絵は両方の端末にそろう。戻して行ごと無くなった作品は、直すまで片方だけに残る（失わない）
        let (a, b) = (set(&devs[0]), set(&devs[1]));
        for (_, h, deleted) in s.contents() {
            assert!(deleted || (a.contains(&h) && b.contains(&h)), "seed {seed}: サーバーの絵が端末に無い {trail}");
        }
        let known: HashSet<String> = s.contents().into_iter().map(|x| x.1).collect();
        assert!(a.symmetric_difference(&b).all(|h| !known.contains(h)), "seed {seed}: そろわない {trail}");
    } else {
        assert_eq!(set(&devs[0]), set(&devs[1]), "seed {seed}: そろわない {trail}");
    }
    let before = (devs[0].contents(), devs[1].contents(), s.contents().len());
    for d in 0..2 {
        sync_checked(&mut devs, d, &s, &c, &log, &parent, &trail, seed);
    }
    assert_eq!(before, (devs[0].contents(), devs[1].contents(), s.contents().len()), "seed {seed}: 落ち着いたあとに動く {trail}");
}

fn read_meta(p: &Path) -> Option<String> {
    let mut f = fs::File::open(p).ok()?;
    let n = f.metadata().ok()?.len();
    chunk::pv6_head(&mut f, n).ok()??.1.meta.and_then(|m| m.work_id).and_then(|v| v.as_str().map(str::to_string))
}

/// 同期の前にどちらかの端末にあった絵は、同期のあとも、端末かゴミ箱かサーバーに（そのままか、直した後の版で）残る
#[allow(clippy::too_many_arguments)]
fn sync_checked(devs: &mut [Dev; 2], d: usize, s: &Mem, c: &FakeClock, log: &Lines, parent: &HashMap<String, String>, trail: &str, seed: u64) {
    let had: HashSet<String> = devs.iter().flat_map(|x| x.contents()).collect();
    let rep = devs[d].sync(s, c, log);
    assert_eq!(rep.end, End::Done, "seed {seed}: {rep:?} {trail}");
    let mut now: HashSet<String> = devs.iter().flat_map(|x| x.contents()).collect();
    for x in devs.iter() {
        now.extend(x.trashed().iter().map(|p| sha(&fs::read(p).unwrap())));
    }
    now.extend(s.contents().into_iter().map(|x| x.1));
    for h in had {
        // 利用者が直して作った後の版が残っていれば、前の版は役目を終えている。無関係な中身に替わった物は赤
        let kept = now.iter().any(|x| std::iter::successors(Some(x), |y| parent.get(*y)).any(|y| *y == h));
        assert!(kept, "seed {seed}: 絵が失われた {trail}{d}S {rep:?}");
    }
}
