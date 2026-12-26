//! V247b: PC 用の口（reqwest）。向き先は引数（配る形で約束の origin だけにする口は次の回）。
use std::time::Duration;

use reqwest::blocking::{Client, RequestBuilder, Response};

use super::transport::{parse_error, Changes, Commit, Error, Manifest, Result, Status, Transport, Version, Work};

pub struct PcTransport {
    client: Client,
    origin: String,
    token: String,
}

impl PcTransport {
    pub fn new(origin: &str, token: &str) -> Result<Self> {
        // reqwest は更新の部品が「TLS の供給元なし」の形で組んでいるので、更新の部品と同じ ring を入れる（入っていればそのまま）
        let _ = rustls::crypto::ring::default_provider().install_default();
        let mut b = Client::builder().connect_timeout(Duration::from_secs(20)).timeout(Duration::from_secs(600)).redirect(reqwest::redirect::Policy::none());
        if origin.starts_with("http://127.0.0.1:") {
            b = b.no_proxy();
        }
        let client = b.build().map_err(|_| Error::Net)?;
        Ok(PcTransport { client, origin: origin.trim_end_matches('/').to_string(), token: token.to_string() })
    }

    fn url(&self, path: &str) -> String {
        format!("{}/api/sync/v1{path}", self.origin)
    }

    fn send(&self, req: RequestBuilder) -> Result<Response> {
        let res = req.bearer_auth(&self.token).send().map_err(|_| Error::Net)?;
        let st = res.status().as_u16();
        if (200..300).contains(&st) {
            return Ok(res);
        }
        let retry = res.headers().get("retry-after").and_then(|v| v.to_str().ok()).and_then(|v| v.parse().ok());
        let body = res.bytes().map_err(|_| Error::Net)?;
        Err(parse_error(st, retry, &body))
    }

    fn json<T: serde::de::DeserializeOwned>(&self, req: RequestBuilder) -> Result<T> {
        let body = self.send(req)?.bytes().map_err(|_| Error::Net)?;
        serde_json::from_slice(&body).map_err(|_| Error::Net)
    }

    fn post<T: serde::de::DeserializeOwned>(&self, path: &str, body: &serde_json::Value) -> Result<T> {
        let bytes = serde_json::to_vec(body).map_err(|_| Error::Net)?;
        self.json(self.client.post(self.url(path)).header("content-type", "application/json").body(bytes))
    }
}

#[derive(serde::Deserialize)]
struct Missing {
    missing: Vec<String>,
}
#[derive(serde::Deserialize)]
struct One {
    work: Work,
}
#[derive(serde::Deserialize)]
struct Versions {
    versions: Vec<Version>,
}

impl Transport for PcTransport {
    fn status(&self) -> Result<Status> {
        self.json(self.client.get(self.url("/status")))
    }
    fn changes(&self, cursor: Option<&str>) -> Result<Changes> {
        // cursor は中身を読まない字。クエリに載せるので％で逃がす
        let q = cursor.map(|c| format!("?cursor={}", percent(c))).unwrap_or_default();
        self.json(self.client.get(self.url(&format!("/changes{q}"))))
    }
    fn blobs_missing(&self, hashes: &[String]) -> Result<Vec<String>> {
        self.post::<Missing>("/blobs/missing", &serde_json::json!({ "hashes": hashes })).map(|m| m.missing)
    }
    fn blob_put(&self, sha: &str, bytes: &[u8]) -> Result<()> {
        self.send(self.client.put(self.url(&format!("/blobs/{sha}"))).header("content-type", "application/octet-stream").body(bytes.to_vec())).map(|_| ())
    }
    fn blob_get(&self, sha: &str) -> Result<Vec<u8>> {
        self.send(self.client.get(self.url(&format!("/blobs/{sha}"))))?.bytes().map(|b| b.to_vec()).map_err(|_| Error::Net)
    }
    fn commit(&self, work_id: &str, body: &Commit) -> Result<Work> {
        let v = serde_json::to_value(body).map_err(|_| Error::Net)?;
        self.post::<One>(&format!("/works/{work_id}/commit"), &v).map(|o| o.work)
    }
    fn manifest(&self, work_id: &str, rev: Option<u32>) -> Result<Manifest> {
        let q = rev.map(|r| format!("?rev={r}")).unwrap_or_default();
        self.json(self.client.get(self.url(&format!("/works/{work_id}{q}"))))
    }
    fn delete(&self, work_id: &str, base_rev: u32) -> Result<Work> {
        self.post::<One>(&format!("/works/{work_id}/delete"), &serde_json::json!({ "base_rev": base_rev })).map(|o| o.work)
    }
    fn restore(&self, work_id: &str) -> Result<Work> {
        self.json::<One>(self.client.post(self.url(&format!("/works/{work_id}/restore")))).map(|o| o.work)
    }
    fn versions(&self, work_id: &str) -> Result<Vec<Version>> {
        self.json::<Versions>(self.client.get(self.url(&format!("/works/{work_id}/versions")))).map(|v| v.versions)
    }
    fn version_restore(&self, work_id: &str, rev: u32) -> Result<Work> {
        self.json::<One>(self.client.post(self.url(&format!("/works/{work_id}/versions/{rev}/restore")))).map(|o| o.work)
    }
}

fn percent(s: &str) -> String {
    s.bytes()
        .map(|b| if b.is_ascii_alphanumeric() || b"-._~".contains(&b) { (b as char).to_string() } else { format!("%{b:02X}") })
        .collect()
}
