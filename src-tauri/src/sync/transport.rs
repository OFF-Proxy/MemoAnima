//! V247b 部C-1: 約束の `sync` の 11 の道を呼ぶ口（REQ_sync_p_v1 §2-3）。中身は PC 用（reqwest・transport_pc.rs）と
//! 試験用（メモリの中の偽物・memfake.rs）。印は呼ぶ側が渡す。
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq)]
pub struct Work {
    pub work_id: String,
    pub rev: u32,
    pub format: String,
    pub size: u64,
    pub title: String,
    pub album: String,
    pub updated_at: String,
    pub deleted_at: Option<String>,
    #[serde(default)]
    pub thumb: Option<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Status {
    pub used_bytes: u64,
    pub quota_bytes: u64,
    pub plan: String,
    pub versions: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Changes {
    pub works: Vec<Work>,
    pub cursor: String,
    pub more: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Manifest {
    pub work_id: String,
    pub rev: u32,
    pub format: String,
    pub size: u64,
    pub blobs: Vec<String>,
    pub created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Commit {
    pub base_rev: u32,
    pub rev: u32,
    pub format: String,
    pub blobs: Vec<String>,
    pub size: u64,
    pub title: String,
    pub album: String,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct Version {
    pub rev: u32,
    pub size: u64,
    pub created_at: String,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Error {
    /// 断りの語（約束の errors）。retry_after は Retry-After の秒
    Api { code: String, retry_after: Option<u64>, missing: Vec<String>, server_rev: Option<u32> },
    /// 404（物が無い・受け口が閉じている）
    NotFound,
    /// つながらない・途中で切れた・答えが読めない
    Net,
}

pub type Result<T> = std::result::Result<T, Error>;

/// 約束の 11 の道
pub trait Transport: Sync {
    fn status(&self) -> Result<Status>;
    fn changes(&self, cursor: Option<&str>) -> Result<Changes>;
    fn blobs_missing(&self, hashes: &[String]) -> Result<Vec<String>>;
    fn blob_put(&self, sha: &str, bytes: &[u8]) -> Result<()>;
    fn blob_get(&self, sha: &str) -> Result<Vec<u8>>;
    fn commit(&self, work_id: &str, body: &Commit) -> Result<Work>;
    fn manifest(&self, work_id: &str, rev: Option<u32>) -> Result<Manifest>;
    fn delete(&self, work_id: &str, base_rev: u32) -> Result<Work>;
    fn restore(&self, work_id: &str) -> Result<Work>;
    fn versions(&self, work_id: &str) -> Result<Vec<Version>>;
    fn version_restore(&self, work_id: &str, rev: u32) -> Result<Work>;
}

/// 断りの答え（{"error": 語, …}）を読む
pub fn parse_error(status: u16, retry_after: Option<u64>, body: &[u8]) -> Error {
    if status == 404 {
        return Error::NotFound;
    }
    let v: serde_json::Value = match serde_json::from_slice(body) {
        Ok(v) => v,
        Err(_) => return Error::Net,
    };
    let Some(code) = v.get("error").and_then(|c| c.as_str()) else {
        return Error::Net;
    };
    let missing = v.get("missing").and_then(|m| m.as_array()).map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect()).unwrap_or_default();
    let server_rev = v.get("server_rev").and_then(|x| x.as_u64()).map(|x| x as u32);
    Error::Api { code: code.to_string(), retry_after, missing, server_rev }
}
