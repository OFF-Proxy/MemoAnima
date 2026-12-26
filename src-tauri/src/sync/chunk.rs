//! V247b 部A: 塊の切り方 `cdc-v1`（REQ_sync_p_v1 §3）。見本は scripts/v247/chunking.ts の `chunkD`。
//!
//! - PV6: ヘッダ（先頭の gzip の 1 つ）を 1 つの塊に・終わりの 16 バイト（トレーラ）を 1 つの塊に（★V257a: トレーラは
//!   ヘッダの長さを持つので、中身の塊に混ぜると長さが変わる保存のたびに最後の塊も送り直していた）・その間を中身で切る
//! - PV5・ヘッダの長さを読めない物: 全体を同じ決まりで切る
//! - gear ハッシュ: 平均 64KiB・最小 16KiB・最大 256KiB。作品が 200MiB を超えるときは平均 256KiB・最小 64KiB・最大 1MiB
//! - 中身で切る所の終わりに 16 バイト未満が残るときは前の塊に付ける
//!
//! 流し読みで切る（作品を丸ごとメモリに載せない）。切り口と同時に、塊ごとと全体の SHA-256 も出す。
use std::io::{self, Read, Seek, SeekFrom};

use serde::de::IgnoredAny;
use serde::Deserialize;
use sha2::{Digest, Sha256};

pub const NAME: &str = "cdc-v1";
/// これより大きい作品は、平均 256KiB で切る（512MiB でも 4000 塊に収める）
pub const BIG_WORK: u64 = 200 * 1024 * 1024;
/// 1 塊の上限（約束の blob_max_bytes）
pub const BLOB_MAX: usize = 64 * 1024 * 1024;
/// PV6 のトレーラの大きさ（`AMPV6END`・ヘッダの長さ・塊の並びの長さ）
pub const TRAILER: u64 = 16;
/// 中身で切る所の終わりがこれより短ければ前の塊に付ける
pub const TAIL_MIN: u64 = 16;
/// ヘッダの gzip を開くときの上限（壊れた長さで大きな確保をしない）
const HEADER_MAX: u64 = 64 * 1024 * 1024;
const HEADER_PLAIN_MAX: u64 = 256 * 1024 * 1024;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Params {
    pub avg: usize,
    pub min: usize,
    pub max: usize,
}

pub fn params(total: u64) -> Params {
    let avg: usize = if total > BIG_WORK { 256 * 1024 } else { 64 * 1024 };
    Params { avg, min: avg >> 2, max: (avg * 4).min(BLOB_MAX) }
}

/// GEAR の表の作り方（chunking.ts と同じ）: 種 0x9e3779b9 から r = r * 1664525 + 1013904223（mod 2^32）を 256 回
pub const GEAR_SEED: u32 = 0x9e37_79b9;
pub const GEAR_MUL: u32 = 1_664_525;
pub const GEAR_ADD: u32 = 1_013_904_223;

pub const fn gear_table() -> [u32; 256] {
    let mut g = [0u32; 256];
    let mut r = GEAR_SEED;
    let mut i = 0;
    while i < 256 {
        r = r.wrapping_mul(GEAR_MUL).wrapping_add(GEAR_ADD);
        g[i] = r;
        i += 1;
    }
    g
}
pub const GEAR: [u32; 256] = gear_table();

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Chunk {
    pub offset: u64,
    pub len: u32,
    pub sha: String,
}

#[derive(Debug, Clone)]
pub struct Chunked {
    pub size: u64,
    /// ファイル全体の SHA-256
    pub sha: String,
    pub chunks: Vec<Chunk>,
}

/// PV6 のヘッダのうち、ここで要る欄（ほかは読み飛ばす）
#[derive(Deserialize)]
pub struct Pv6Head {
    pub magic: String,
    pub version: f64,
    pub width: f64,
    pub height: f64,
    pub meta: Option<Pv6Meta>,
    #[allow(dead_code)]
    frames: Vec<IgnoredAny>,
    #[allow(dead_code)]
    blobs: Vec<IgnoredAny>,
}
#[derive(Deserialize)]
pub struct Pv6Meta {
    #[serde(rename = "workId")]
    pub work_id: Option<serde_json::Value>,
}

/// PV6 のヘッダ（圧縮の長さと中身）。pv6.ts の読み手が開けるものだけ Some（壊れたものは None＝全体を切る）
pub fn pv6_head<R: Read + Seek>(r: &mut R, size: u64) -> io::Result<Option<(u64, Pv6Head)>> {
    if size < TRAILER {
        return Ok(None);
    }
    let mut tail = [0u8; 16];
    r.seek(SeekFrom::Start(size - TRAILER))?;
    r.read_exact(&mut tail)?;
    if &tail[0..8] != b"AMPV6END" {
        return Ok(None);
    }
    let header = u32::from_le_bytes([tail[8], tail[9], tail[10], tail[11]]) as u64;
    let blobs = u32::from_le_bytes([tail[12], tail[13], tail[14], tail[15]]) as u64;
    if header < 2 || header > HEADER_MAX || header + blobs + TRAILER != size {
        return Ok(None);
    }
    r.seek(SeekFrom::Start(0))?;
    let mut gz = vec![0u8; header as usize];
    r.read_exact(&mut gz)?;
    if gz[0] != 0x1f || gz[1] != 0x8b {
        return Ok(None);
    }
    let mut plain = Vec::new();
    let mut dec = flate2::read::GzDecoder::new(&gz[..]).take(HEADER_PLAIN_MAX);
    if dec.read_to_end(&mut plain).is_err() {
        return Ok(None);
    }
    let Ok(head) = serde_json::from_slice::<Pv6Head>(&plain) else {
        return Ok(None);
    };
    if head.magic != "ANIMEMO" || head.version != 6.0 || head.width != 320.0 || head.height != 240.0 {
        return Ok(None);
    }
    Ok(Some((header, head)))
}

/// 1 つの作品を流し読みで切る。`size` はファイルの大きさ（読みながら違えば失敗＝途中で書き換わった）
pub fn chunk_reader<R: Read + Seek>(r: &mut R, size: u64) -> io::Result<Chunked> {
    let head_len = pv6_head(r, size)?.map(|(h, _)| h);
    r.seek(SeekFrom::Start(0))?;
    let p = params(size);
    let mask: u32 = (1u32 << p.avg.trailing_zeros()) - 1;
    let mut whole = Sha256::new();
    let mut chunks = Vec::new();
    let mut cur = Sha256::new();
    let mut start: u64 = 0; // いまの塊の頭
    let mut pos: u64 = 0; // 次に読むバイトの位置
    let mut h: u32 = 0;
    let mut no_more_cuts = false;
    // 中身で切る所の終わり。正しい PV6 は、そのあとのトレーラを別の塊にする
    let body_end = if head_len.is_some() { size - TRAILER } else { size };
    let mut buf = vec![0u8; 64 * 1024];
    loop {
        let n = match r.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        let b = &buf[..n];
        if pos + n as u64 > size {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "size changed"));
        }
        whole.update(b);
        let lim = body_end.saturating_sub(pos).min(n as u64) as usize; // この読みの中で、中身で切る所の長さ
        let mut from = 0; // この読みの中で、いまの塊にまだ入れていない所の頭
        let mut i = 0;
        // ヘッダの塊: 中身を見ずに head_len まで
        if let Some(hl) = head_len {
            if pos < hl {
                let take = ((hl - pos) as usize).min(n);
                i = take;
                if pos + take as u64 == hl {
                    cur.update(&b[..take]);
                    push(&mut chunks, &mut cur, &mut start, hl);
                    from = take;
                }
            }
        }
        while i < lim {
            h = h.wrapping_shl(1).wrapping_add(GEAR[b[i] as usize]);
            let end = pos + i as u64 + 1;
            let len = (end - start) as usize;
            if !no_more_cuts && ((len >= p.min && h & mask == 0) || len >= p.max) {
                let rest = body_end - end;
                if rest > 0 && rest < TAIL_MIN {
                    no_more_cuts = true; // 終わりの 16 バイト未満は、この塊に付ける
                } else {
                    cur.update(&b[from..=i]);
                    push(&mut chunks, &mut cur, &mut start, end);
                    from = i + 1;
                    h = 0;
                }
            }
            i += 1;
        }
        cur.update(&b[from..lim]);
        if body_end < size {
            // トレーラの前でいまの塊を閉じ、残りはトレーラの塊へ
            if start < body_end && pos + lim as u64 == body_end {
                push(&mut chunks, &mut cur, &mut start, body_end);
            }
            cur.update(&b[lim..n]);
        }
        pos += n as u64;
    }
    if pos != size {
        return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "size changed"));
    }
    if start < size {
        push(&mut chunks, &mut cur, &mut start, size);
    }
    Ok(Chunked { size, sha: hex::encode(whole.finalize()), chunks })
}

fn push(chunks: &mut Vec<Chunk>, cur: &mut Sha256, start: &mut u64, end: u64) {
    let sha = hex::encode(std::mem::take(cur).finalize());
    chunks.push(Chunk { offset: *start, len: (end - *start) as u32, sha });
    *start = end;
}

pub fn chunk_file(path: &std::path::Path) -> io::Result<Chunked> {
    let mut f = std::fs::File::open(path)?;
    let size = f.metadata()?.len();
    chunk_reader(&mut f, size)
}
