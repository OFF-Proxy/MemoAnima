//! V247b 部B-3: 作品の ID（REQ_sync_p_v1 §5-2）。ファイルの中の meta.workId（PV6 のヘッダだけを読む）→
//! 無ければ中身の SHA-256 から UUID v4 の形。同じ ID が 2 つあるときは、状態に場所を覚えている方がその ID、
//! もう 1 つは乱数の ID（状態に覚える・ファイルは書き換えない）。
use std::collections::{BTreeMap, HashSet};

use super::state::Entry;

/// 約束の work_id の正規表現と同じ
pub fn is_work_id(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 36 {
        return false;
    }
    b.iter().enumerate().all(|(i, &c)| match i {
        8 | 13 | 18 | 23 => c == b'-',
        14 => c == b'4',
        19 => matches!(c, b'8' | b'9' | b'a' | b'b'),
        _ => c.is_ascii_digit() || (b'a'..=b'f').contains(&c),
    })
}

/// 16 バイトから UUID v4 の形（版と種類のビットを立てる）
pub fn uuid_v4_from(mut b: [u8; 16]) -> String {
    b[6] = (b[6] & 0x0f) | 0x40;
    b[8] = (b[8] & 0x3f) | 0x80;
    let h = hex::encode(b);
    format!("{}-{}-{}-{}-{}", &h[0..8], &h[8..12], &h[12..16], &h[16..20], &h[20..32])
}

/// 中身の SHA-256（字）から決まる ID
pub fn derived_id(sha_hex: &str) -> String {
    let mut b = [0u8; 16];
    let raw = hex::decode(&sha_hex[..32.min(sha_hex.len())]).unwrap_or_default();
    b[..raw.len().min(16)].copy_from_slice(&raw[..raw.len().min(16)]);
    uuid_v4_from(b)
}

pub fn random_id() -> String {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).expect("乱数が取れない");
    uuid_v4_from(b)
}

/// ID を決めるのに要る手元の 1 本
#[derive(Debug, Clone)]
pub struct Found {
    pub album: String,
    pub file: String,
    pub sha: String,
    pub meta_id: Option<String>,
    /// 作品として読めた（途中で切れた・壊れた・中身が別の物は false）
    pub readable: bool,
}

/// 手元の一覧（アルバム・ファイル名の順に並んでいること）の 1 本ずつに ID を決める
pub fn assign(files: &[Found], works: &BTreeMap<String, Entry>, mut random: impl FnMut() -> String) -> Vec<String> {
    let mut out: Vec<Option<String>> = vec![None; files.len()];
    let mut taken: HashSet<String> = HashSet::new();
    let meta = |f: &Found| f.meta_id.as_deref().filter(|m| is_work_id(m)).map(str::to_string);
    let give = |i: usize, id: String, out: &mut Vec<Option<String>>, taken: &mut HashSet<String>| {
        taken.insert(id.clone());
        out[i] = Some(id);
    };
    // 0) 読めないファイルは、その場所に覚えている作品の物（壊れただけで「消した」にしない）
    for (i, f) in files.iter().enumerate() {
        if f.readable {
            continue;
        }
        let hit = works.iter().find(|(id, e)| !taken.contains(*id) && e.album == f.album && e.file == f.file).map(|(id, _)| id.clone());
        if let Some(id) = hit {
            give(i, id, &mut out, &mut taken);
        }
    }
    // 1) 覚えている場所にあり、同じ作品だと言える: 中の ID が覚えたときのままか、その作品の ID。
    //    中の ID が無ければ、中身も最後に同期したままのときだけ（消した作品の場所へ別の作品の名前を変えたら、番号は中身について行く）
    for (i, f) in files.iter().enumerate() {
        if out[i].is_some() {
            continue;
        }
        let m = meta(f);
        let hit = works.iter().find(|(id, e)| {
            !taken.contains(*id)
                && e.album == f.album
                && e.file == f.file
                && match &m {
                    Some(m) => e.meta_id.as_ref() == Some(m) || m == *id,
                    None => e.meta_id.is_none() && e.base.as_ref().is_some_and(|b| b.sha == f.sha),
                }
        });
        if let Some((id, _)) = hit {
            give(i, id.clone(), &mut out, &mut taken);
        }
    }
    // 1b) 中の ID があり、中身が最後に同期したまま（同じ中の ID の写しが 2 つあるとき、並びの順で番号を取り違えない）
    for (i, f) in files.iter().enumerate() {
        if out[i].is_some() {
            continue;
        }
        let Some(m) = meta(f) else { continue };
        let same = |e: &Entry| e.base.as_ref().is_some_and(|b| b.sha == f.sha);
        let hit = works
            .iter()
            .find(|(id, e)| !taken.contains(*id) && **id == m && same(e))
            .or_else(|| works.iter().find(|(id, e)| !taken.contains(*id) && e.meta_id.as_deref() == Some(m.as_str()) && same(e)))
            .map(|(id, _)| id.clone());
        if let Some(id) = hit {
            give(i, id, &mut out, &mut taken);
        }
    }
    // 2) 中の ID が状態の作品で、まだ決まっていない（移した・名前を変えた・別の場所へ置き換えた）
    for (i, f) in files.iter().enumerate() {
        if out[i].is_some() {
            continue;
        }
        if let Some(m) = meta(f) {
            if works.contains_key(&m) && !taken.contains(&m) {
                give(i, m, &mut out, &mut taken);
            }
        }
    }
    // 3) 中の ID が無く、最後に同期した中身が同じ（移した・名前を変えた）
    for (i, f) in files.iter().enumerate() {
        if out[i].is_some() || meta(f).is_some() {
            continue;
        }
        let hit = works.iter().find(|(id, e)| !taken.contains(*id) && e.base.as_ref().is_some_and(|b| b.sha == f.sha)).map(|(id, _)| id.clone());
        if let Some(id) = hit {
            give(i, id, &mut out, &mut taken);
        }
    }
    // 4) 中の ID が無く、覚えている場所にある（その場で直した・まだ一度も同期していない）
    for (i, f) in files.iter().enumerate() {
        if out[i].is_some() || meta(f).is_some() {
            continue;
        }
        let hit = works.iter().find(|(id, e)| !taken.contains(*id) && e.album == f.album && e.file == f.file && e.meta_id.is_none()).map(|(id, _)| id.clone());
        if let Some(id) = hit {
            give(i, id, &mut out, &mut taken);
        }
    }
    // 5) 残り: 中の ID か、中身からの ID。もう使われていれば乱数
    for (i, f) in files.iter().enumerate() {
        if out[i].is_some() {
            continue;
        }
        let mut id = meta(f).unwrap_or_else(|| derived_id(&f.sha));
        // 状態にある別の作品の番号は使わない（ここまでの段で合わなかった＝別の作品）
        while taken.contains(&id) || works.contains_key(&id) {
            id = random();
        }
        give(i, id, &mut out, &mut taken);
    }
    out.into_iter().map(|x| x.expect("全部に決めた")).collect()
}
