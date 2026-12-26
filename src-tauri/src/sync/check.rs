//! V247b: 送る前と置く前の確かめ（壊れた作品で、良い版を置き換えない）。本体の読み手（pv6.ts・serialize.ts）が開ける形だけを通す。
//! pv6: ヘッダ・コマの参照・塊表（並び・長さ・CRC32）を見て、**塊を 1 つずつ最後まで開く**。
//! pv5: gzip の中の JSON を最後まで読み、コマのレイヤーの長さを見る。どちらも作品を丸ごと展開して持たない。
use std::collections::BTreeMap;
use std::fmt;
use std::fs::File;
use std::io::{self, BufReader, Read, Seek, SeekFrom};

use serde::de::{self, Deserializer, Visitor};
use serde::Deserialize;

use super::chunk;

/// 先頭の gzip を少しだけ開いて、PV5（版 1〜5 の字で始まる）かを見る
pub fn looks_like_pv5(f: &mut File) -> io::Result<bool> {
    f.seek(SeekFrom::Start(0))?;
    let mut head = Vec::new();
    let mut dec = flate2::read::GzDecoder::new(&mut *f).take(40);
    if dec.read_to_end(&mut head).is_err() {
        return Ok(false);
    }
    const P: &[u8] = br#"{"magic":"ANIMEMO","version":"#;
    Ok(head.starts_with(P) && head.get(P.len()).is_some_and(|d| (b'1'..=b'5').contains(d)) && !head.get(P.len() + 1).is_some_and(u8::is_ascii_digit))
}

const PIXELS: u64 = 320 * 240;

/// 塊表とコマの参照。magic・版・作品の大きさは `chunk::pv6_head` が先に見ている
#[derive(Deserialize)]
struct Head {
    frames: Vec<FrameRefs>,
    blobs: Vec<Blob>,
}
#[derive(Deserialize)]
struct FrameRefs {
    layers: BTreeMap<String, u64>,
}
#[derive(Deserialize)]
struct Blob {
    o: u64,
    n: u64,
    c: u64,
    r: u64,
    #[serde(default)]
    b: Option<u64>,
}

#[derive(Deserialize)]
struct Pv5 {
    magic: String,
    version: f64,
    width: f64,
    height: f64,
    #[serde(rename = "indexBits", default)]
    index_bits: Option<f64>,
    frames: Vec<Pv5Frame>,
}
#[derive(Deserialize)]
struct Pv5Frame {
    layers: BTreeMap<String, Base64Len>,
}
/// base64 の字を確かめて、開いた長さだけを持つ
struct Base64Len(u64);
impl<'de> Deserialize<'de> for Base64Len {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl Visitor<'_> for V {
            type Value = Base64Len;
            fn expecting(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str("base64")
            }
            fn visit_str<E: de::Error>(self, s: &str) -> Result<Base64Len, E> {
                let b = s.as_bytes();
                let pad = b.iter().rev().take_while(|&&c| c == b'=').count();
                let body = &b[..b.len() - pad];
                if b.len() % 4 != 0 || pad > 2 || !body.iter().all(|&c| c.is_ascii_alphanumeric() || c == b'+' || c == b'/') {
                    return Err(E::custom("base64"));
                }
                Ok(Base64Len(b.len() as u64 / 4 * 3 - pad as u64))
            }
        }
        d.deserialize_str(V)
    }
}

/// 送ってよい・置いてよい中身か
pub fn verify(path: &std::path::Path, format: &str) -> io::Result<bool> {
    let mut f = File::open(path)?;
    let size = f.metadata()?.len();
    match format {
        "pv6" => verify_pv6(&mut f, size),
        "pv5" => verify_pv5(&mut f),
        _ => Ok(false),
    }
}

fn verify_pv5(f: &mut File) -> io::Result<bool> {
    if !looks_like_pv5(f)? {
        return Ok(false);
    }
    f.seek(SeekFrom::Start(0))?;
    // 最後まで読むので、gzip の CRC と長さもここで見られる
    let Ok(doc) = serde_json::from_reader::<_, Pv5>(BufReader::with_capacity(64 * 1024, flate2::read::GzDecoder::new(f))) else { return Ok(false) };
    let want = PIXELS * if doc.index_bits == Some(16.0) { 2 } else { 1 };
    Ok(doc.magic == "ANIMEMO"
        && (1.0..=5.0).contains(&doc.version)
        && doc.width == 320.0
        && doc.height == 240.0
        && doc.frames.iter().all(|fr| fr.layers.values().all(|l| l.0 == want)))
}

/// gzip の 1 つが、ちょうど `want` バイトに開け、後ろに余りが無い
fn inflates_to(z: &[u8], want: u64, out: &mut Vec<u8>) -> bool {
    let mut d = flate2::bufread::GzDecoder::new(z);
    out.clear();
    if (&mut d).take(want + 1).read_to_end(out).is_err() {
        return false;
    }
    out.len() as u64 == want && d.into_inner().is_empty()
}

fn verify_pv6(f: &mut File, size: u64) -> io::Result<bool> {
    let Some((header, _)) = chunk::pv6_head(f, size)? else { return Ok(false) };
    f.seek(SeekFrom::Start(0))?;
    let mut plain = Vec::new();
    if flate2::read::GzDecoder::new((&mut *f).take(header)).read_to_end(&mut plain).is_err() {
        return Ok(false);
    }
    let Ok(head) = serde_json::from_slice::<Head>(&plain) else { return Ok(false) };
    let count = head.blobs.len() as u64;
    if !head.frames.iter().all(|fr| fr.layers.values().all(|&i| i < count)) {
        return Ok(false);
    }
    let section = size - header - 16;
    let mut off = 0u64;
    let (mut z, mut out) = (Vec::new(), Vec::new());
    f.seek(SeekFrom::Start(header))?;
    for b in &head.blobs {
        let want = PIXELS * if b.b == Some(16) { 2 } else { 1 };
        // off は section 以下のまま（足し算はあふれない形で比べる）
        if b.o != off || b.n < 18 || b.n > section - off || b.r != want || b.n > want + 65536 {
            return Ok(false);
        }
        z.resize(b.n as usize, 0);
        f.read_exact(&mut z)?;
        let mut crc = flate2::Crc::new();
        crc.update(&z);
        if crc.sum() as u64 != b.c & 0xffff_ffff {
            return Ok(false);
        }
        if !inflates_to(&z, want, &mut out) {
            return Ok(false);
        }
        off += b.n;
    }
    Ok(off == section)
}
