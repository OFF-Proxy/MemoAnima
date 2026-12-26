//! V247b 部B-1: 目録の順に塊を一時のファイルへ書き、確かめてから名前を替えて置く（REQ_sync_p_v1 §2-1・不変条件 3）。
//! 置き先（ライブラリ）は知らない。呼ぶ側が受け取った道を置く。合わなければ置かずに一時のファイルを消す。
use std::fs::{self, File};
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

/// 組み立て中・組み立て終えた一時のファイルの頭（起動のときに片付ける）
const PREFIX: &str = "sync-in-";

#[derive(Debug)]
pub enum Error<E> {
    /// 塊を受け取れなかった（呼ぶ側の失敗）
    Fetch(E),
    Io(io::Error),
    /// 受け取った中身が目録と合わない
    Mismatch(&'static str),
}
impl<E> From<io::Error> for Error<E> {
    fn from(e: io::Error) -> Self {
        Error::Io(e)
    }
}

pub struct Expected<'a> {
    pub blobs: &'a [String],
    pub size: u64,
    pub format: &'a str,
}

/// 組み立てて、置く前の完成した一時のファイルを返す。`tag` はファイル名の一意の字
pub fn assemble<E>(
    dir: &Path,
    tag: &str,
    want: &Expected,
    mut fetch: impl FnMut(&str) -> Result<Vec<u8>, E>,
) -> Result<PathBuf, Error<E>> {
    fs::create_dir_all(dir)?;
    let part = dir.join(format!("{PREFIX}{tag}.part"));
    let done = dir.join(format!("{PREFIX}{tag}.work"));
    let r = write_and_check(&part, want, &mut fetch).and_then(|()| Ok(fs::rename(&part, &done)?));
    match r {
        Ok(()) => Ok(done),
        Err(e) => {
            let _ = fs::remove_file(&part);
            Err(e)
        }
    }
}

fn write_and_check<E>(part: &Path, want: &Expected, fetch: &mut impl FnMut(&str) -> Result<Vec<u8>, E>) -> Result<(), Error<E>> {
    let mut f = fs::OpenOptions::new().write(true).read(true).create(true).truncate(true).open(part)?;
    let mut total: u64 = 0;
    for h in want.blobs {
        let b = fetch(h).map_err(Error::Fetch)?;
        if hex::encode(Sha256::digest(&b)) != *h {
            return Err(Error::Mismatch("blob-hash"));
        }
        total += b.len() as u64;
        if total > want.size {
            return Err(Error::Mismatch("size"));
        }
        f.write_all(&b)?;
    }
    if total != want.size {
        return Err(Error::Mismatch("size"));
    }
    check_format(&mut f, total, want.format)?;
    f.sync_all()?;
    Ok(())
}

fn check_format<E>(f: &mut File, size: u64, format: &str) -> Result<(), Error<E>> {
    let mut head = [0u8; 2];
    f.seek(SeekFrom::Start(0))?;
    if f.read_exact(&mut head).is_err() || head != [0x1f, 0x8b] {
        return Err(Error::Mismatch("not-gzip"));
    }
    if format == "pv6" {
        let mut tail = [0u8; 16];
        if size < 16 {
            return Err(Error::Mismatch("trailer"));
        }
        f.seek(SeekFrom::Start(size - 16))?;
        f.read_exact(&mut tail)?;
        let header = u32::from_le_bytes([tail[8], tail[9], tail[10], tail[11]]) as u64;
        let blobs = u32::from_le_bytes([tail[12], tail[13], tail[14], tail[15]]) as u64;
        if &tail[0..8] != b"AMPV6END" || header + blobs + 16 != size {
            return Err(Error::Mismatch("trailer"));
        }
    } else if format != "pv5" {
        return Err(Error::Mismatch("format"));
    }
    Ok(())
}

/// 起動のとき、残った一時のファイルを片付ける（置く前に落ちた物）。消した数
pub fn cleanup(dir: &Path) -> usize {
    let Ok(rd) = fs::read_dir(dir) else { return 0 };
    let mut n = 0;
    for e in rd.flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if name.starts_with(PREFIX) && (name.ends_with(".part") || name.ends_with(".work")) && fs::remove_file(e.path()).is_ok() {
            n += 1;
        }
    }
    n
}
