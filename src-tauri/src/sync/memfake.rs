//! 試験用の口: メモリの中の偽の預かり（約束の sync の決まり・ギャラリーの線の答え 2026-12-25・12-26 のとおり。
//! scripts/v247_fake_sync.mjs と同じ決まり）。
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use sha2::{Digest, Sha256};

use super::transport::{Changes, Commit, Error, Manifest, Result, Status, Transport, Version, Work};

#[derive(Debug, Clone)]
struct W {
    w: Work,
    seq: u64,
    blobs: Vec<String>,
    last: Commit,
}

#[derive(Debug, Default)]
pub struct Server {
    works: HashMap<String, W>,
    pub blobs: HashMap<String, Vec<u8>>,
    seq: u64,
    pub quota: u64,
    pub puts: u64,
    pub put_bytes: u64,
    pub commits: u64,
    /// 次の commit の前に、片付けが先頭の塊を消す（missing_blobs の道）
    pub sweep_next: bool,
    /// 次の commit の直前に、ほかの端末がその作品をゴミ箱へ移す（conflict の道）
    pub trash_before_commit: bool,
}

pub struct Mem {
    pub s: Mutex<Server>,
    /// この回数だけ、次の頼みを断る（語, Retry-After）
    pub fail: Mutex<Vec<(&'static str, u64)>>,
    /// 受け口が閉じている（時計の前・止めている間＝どの道も 404）
    pub closed: AtomicBool,
}

/// ある時点のサーバー（データベースを前の時点に戻すときの元）。塊の置き場は戻らない
#[derive(Debug, Clone)]
pub struct Point {
    works: HashMap<String, W>,
}

impl Mem {
    pub fn new() -> Self {
        Mem { s: Mutex::new(Server { quota: 1 << 30, ..Server::default() }), fail: Mutex::new(Vec::new()), closed: AtomicBool::new(false) }
    }
    pub fn point(&self) -> Point {
        Point { works: self.s.lock().unwrap().works.clone() }
    }
    /// その時点へ戻す。全部の作品の変わった順の番号は、前の最大より大きくする（本物の戻す手順と同じ）。
    /// `updated_at` は書き直さない
    pub fn rollback(&self, p: &Point) {
        let mut s = self.s.lock().unwrap();
        let mut works = p.works.clone();
        let mut order: Vec<(u64, String)> = works.iter().map(|(id, w)| (w.seq, id.clone())).collect();
        order.sort();
        for (_, id) in order {
            s.seq += 1;
            works.get_mut(&id).unwrap().seq = s.seq;
        }
        s.works = works;
    }
    /// 中身はそのまま、`updated_at` だけが変わる（戻す手順で目録から足し直した作品）
    pub fn touch(&self, id: &str) {
        let mut s = self.s.lock().unwrap();
        s.seq += 1;
        let seq = s.seq;
        let w = s.works.get_mut(id).unwrap();
        w.seq = seq;
        w.w.updated_at = stamp(seq);
    }
    /// `write`: 塊の送りと確定。daily_limit はこの 2 つにだけ返る（本物の預かりと同じ）
    fn gate(&self, write: bool) -> Result<()> {
        if self.closed.load(Ordering::SeqCst) {
            return Err(Error::NotFound);
        }
        let mut f = self.fail.lock().unwrap();
        if !write && f.last().is_some_and(|(c, _)| *c == "daily_limit") {
            return Ok(());
        }
        if let Some((code, after)) = f.pop() {
            return Err(match code {
                "net" => Error::Net,
                "404" => Error::NotFound,
                _ => err(code, Some(after)),
            });
        }
        Ok(())
    }
    /// 片付けがその作品を完全に消した（changes の並びに二度と出ない・ゴミ箱の期限の後）
    pub fn purge(&self, id: &str) {
        self.s.lock().unwrap().works.remove(id);
    }
    /// サーバーの今の版の中身の SHA-256（ゴミ箱の物も）
    pub fn contents(&self) -> Vec<(String, String, bool)> {
        let s = self.s.lock().unwrap();
        s.works
            .iter()
            .map(|(id, w)| {
                let mut h = Sha256::new();
                for b in &w.blobs {
                    h.update(&s.blobs[b]);
                }
                (id.clone(), hex::encode(h.finalize()), w.w.deleted_at.is_some())
            })
            .collect()
    }
}

fn err(code: &str, retry_after: Option<u64>) -> Error {
    Error::Api { code: code.to_string(), retry_after, missing: Vec::new(), server_rev: None }
}

/// 版の変わらない変更（消す・戻す・足し直し）でも、時刻は変わる
fn stamp(seq: u64) -> String {
    format!("u{seq:020}")
}

/// `.kwz`・`.ppm` のファイルの始まり（本物の預かりと同じ 2 つの欄まで見る・16 バイトより短ければ断らない）
pub fn foreign_head(b: &[u8]) -> bool {
    if b.len() < 16 {
        return false;
    }
    let kwz = &b[..3] == b"KFH" && (1..=4096).contains(&u32::from_le_bytes([b[4], b[5], b[6], b[7]]));
    let ppm = &b[..4] == b"PARA" && u16::from_le_bytes([b[14], b[15]]) == 0x24;
    kwz || ppm
}

fn used(s: &Server) -> u64 {
    s.works.values().filter(|w| w.w.deleted_at.is_none()).map(|w| w.w.size).sum()
}

impl Transport for Mem {
    fn status(&self) -> Result<Status> {
        self.gate(false)?;
        let s = self.s.lock().unwrap();
        Ok(Status { used_bytes: used(&s), quota_bytes: s.quota, plan: "free".into(), versions: false })
    }
    fn changes(&self, cursor: Option<&str>) -> Result<Changes> {
        self.gate(false)?;
        let s = self.s.lock().unwrap();
        let after: u64 = cursor.and_then(|c| c.parse().ok()).unwrap_or(0);
        let mut all: Vec<&W> = s.works.values().filter(|w| w.seq > after).collect();
        all.sort_by_key(|w| w.seq);
        let page: Vec<&W> = all.iter().take(3).copied().collect(); // 小さい頁で more を通す
        let last = page.last().map(|w| w.seq).unwrap_or(after);
        Ok(Changes { works: page.iter().map(|w| w.w.clone()).collect(), cursor: last.to_string(), more: all.len() > page.len() })
    }
    fn blobs_missing(&self, hashes: &[String]) -> Result<Vec<String>> {
        self.gate(false)?;
        let s = self.s.lock().unwrap();
        Ok(hashes.iter().filter(|h| !s.blobs.contains_key(*h)).cloned().collect())
    }
    fn blob_put(&self, sha: &str, bytes: &[u8]) -> Result<()> {
        self.gate(true)?;
        let mut s = self.s.lock().unwrap();
        s.put_bytes += bytes.len() as u64;
        if hex::encode(Sha256::digest(bytes)) != sha {
            return Err(err("invalid_request", None));
        }
        if foreign_head(bytes) {
            return Err(err("unsupported_format", None));
        }
        s.blobs.insert(sha.to_string(), bytes.to_vec());
        s.puts += 1;
        Ok(())
    }
    fn blob_get(&self, sha: &str) -> Result<Vec<u8>> {
        self.gate(false)?;
        self.s.lock().unwrap().blobs.get(sha).cloned().ok_or(Error::NotFound)
    }
    fn commit(&self, id: &str, b: &Commit) -> Result<Work> {
        self.gate(true)?;
        let mut s = self.s.lock().unwrap();
        if std::mem::take(&mut s.sweep_next) {
            if let Some(first) = b.blobs.first() {
                s.blobs.remove(first);
            }
        }
        if s.trash_before_commit && s.works.contains_key(id) {
            s.trash_before_commit = false;
            s.seq += 1;
            let seq = s.seq;
            let w = s.works.get_mut(id).unwrap();
            w.w.deleted_at = Some(stamp(seq));
            w.w.updated_at = stamp(seq);
            w.seq = seq;
        }
        let cur = s.works.get(id).cloned();
        if let Some(w) = &cur {
            if w.w.rev == b.rev && w.w.deleted_at.is_none() && &w.last == b {
                return Ok(w.w.clone());
            }
        }
        let cur_rev = cur.as_ref().map(|w| w.w.rev).unwrap_or(0);
        // 行の無い作品は、塊の確かめが先（missing_blobs のあと conflict・本物の預かりと同じ）
        if cur.is_none() && b.base_rev > 0 {
            let missing: Vec<String> = b.blobs.iter().filter(|h| !s.blobs.contains_key(*h)).cloned().collect();
            if !missing.is_empty() {
                return Err(Error::Api { code: "missing_blobs".into(), retry_after: None, missing, server_rev: None });
            }
        }
        // ゴミ箱の作品への commit は、どれも conflict（本物の預かりと同じ）
        if b.base_rev != cur_rev || b.rev <= b.base_rev || cur.as_ref().is_some_and(|w| w.w.deleted_at.is_some()) {
            return Err(Error::Api { code: "conflict".into(), retry_after: None, missing: Vec::new(), server_rev: Some(cur_rev) });
        }
        let missing: Vec<String> = b.blobs.iter().filter(|h| !s.blobs.contains_key(*h)).cloned().collect();
        if !missing.is_empty() {
            return Err(Error::Api { code: "missing_blobs".into(), retry_after: None, missing, server_rev: None });
        }
        let total: u64 = b.blobs.iter().map(|h| s.blobs[h].len() as u64).sum();
        if total != b.size {
            return Err(err("invalid_request", None));
        }
        let others = used(&s) - cur.as_ref().filter(|w| w.w.deleted_at.is_none()).map(|w| w.w.size).unwrap_or(0);
        if others + b.size > s.quota {
            return Err(err("quota_exceeded", None));
        }
        s.seq += 1;
        s.commits += 1;
        let seq = s.seq;
        let w = Work { work_id: id.into(), rev: b.rev, format: b.format.clone(), size: b.size, title: b.title.clone(), album: b.album.clone(), updated_at: stamp(seq), deleted_at: None, thumb: None };
        s.works.insert(id.into(), W { w: w.clone(), seq, blobs: b.blobs.clone(), last: b.clone() });
        Ok(w)
    }
    fn manifest(&self, id: &str, _rev: Option<u32>) -> Result<Manifest> {
        self.gate(false)?;
        let s = self.s.lock().unwrap();
        let w = s.works.get(id).ok_or(Error::NotFound)?;
        Ok(Manifest { work_id: id.into(), rev: w.w.rev, format: w.w.format.clone(), size: w.w.size, blobs: w.blobs.clone(), created_at: "t".into() })
    }
    fn delete(&self, id: &str, base_rev: u32) -> Result<Work> {
        self.gate(false)?;
        let mut s = self.s.lock().unwrap();
        let seq = s.seq + 1;
        let w = s.works.get_mut(id).ok_or(Error::NotFound)?;
        if w.w.deleted_at.is_some() {
            return Ok(w.w.clone()); // もうゴミ箱: base_rev を見ずに 200
        }
        if base_rev != w.w.rev {
            return Err(Error::Api { code: "conflict".into(), retry_after: None, missing: Vec::new(), server_rev: Some(w.w.rev) });
        }
        w.w.deleted_at = Some(stamp(seq)); // rev は進めない
        w.w.updated_at = stamp(seq);
        w.seq = seq;
        let out = w.w.clone();
        s.seq = seq;
        Ok(out)
    }
    fn restore(&self, id: &str) -> Result<Work> {
        self.gate(false)?;
        let mut s = self.s.lock().unwrap();
        let (size, quota) = (used(&s), s.quota);
        let seq = s.seq + 1;
        let w = s.works.get_mut(id).ok_or(Error::NotFound)?;
        if w.w.deleted_at.is_none() {
            return Ok(w.w.clone()); // ゴミ箱に無い: そのまま 200
        }
        if size + w.w.size > quota {
            return Err(err("quota_exceeded", None));
        }
        w.w.deleted_at = None; // rev は進めない
        w.w.updated_at = stamp(seq);
        w.seq = seq;
        let out = w.w.clone();
        s.seq = seq;
        Ok(out)
    }
    fn versions(&self, _id: &str) -> Result<Vec<Version>> {
        Err(err("pass_required", None))
    }
    fn version_restore(&self, _id: &str, _rev: u32) -> Result<Work> {
        Err(err("pass_required", None))
    }
}
