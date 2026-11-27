//! HTTP client for the `/v1` JSON envelope.
use crate::safety::mask;
use rand::Rng;
use serde_json::{json, Value};
use std::io::Read;
use std::time::Duration;

#[derive(Debug, Clone)]
pub struct ApiError {
    /// HTTP status (0 = transport failure)
    pub status: u16,
    /// Stable server error code (e.g. `LEASE_EXPIRED`) or a client code (`TRANSPORT`, `DECODE`)
    pub code: String,
    pub message: String,
    pub retryable: bool,
    pub retry_after: Option<u64>,
    pub details: Value,
    pub request_id: Option<String>,
}
impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({}): {}", self.code, self.status, mask(&self.message))
    }
}
impl std::error::Error for ApiError {}
impl ApiError {
    pub fn local(code: &str, message: impl Into<String>) -> Self {
        ApiError { status: 0, code: code.into(), message: message.into(), retryable: false, retry_after: None, details: Value::Null, request_id: None }
    }
    /// Process exit code table (documented in docs/CLI_GUIDE.md).
    pub fn exit_code(&self) -> i32 {
        match self.code.as_str() {
            "APPROVAL_REQUIRED" => 12,
            "INTEGRITY_FAILED" | "HASH_MISMATCH" => 11,
            "LOCAL" | "CONFIG" | "IO" => 10,
            "PENDING_APPROVAL" => 13,
            "STOPPED" => 14,
            _ => match self.status {
                401 => 3,
                403 => 4,
                404 => 5,
                409 => 6,
                400 | 413 | 422 => 7,
                429 => 8,
                0 | 500..=599 => 9,
                _ => 1,
            },
        }
    }
}

#[derive(Debug, Clone)]
pub struct Envelope {
    pub data: Value,
    pub meta: Value,
    pub request_id: Option<String>,
    pub status: u16,
    pub replayed: bool,
}

pub struct Client {
    pub server: String,
    agent: ureq::Agent,
    pub token: Option<String>,
    pub max_attempts: u32,
    pub user_agent: String,
}

fn is_local(server: &str) -> bool {
    server.contains("://127.") || server.contains("://localhost") || server.contains("://[::1]")
}

impl Client {
    pub fn new(server: &str, user_agent: &str) -> Self {
        let server = server.trim_end_matches('/').to_string();
        let mut b = ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(10)).timeout(Duration::from_secs(60)).user_agent(user_agent);
        // the proxy-from-env feature defaults to on; never route loopback traffic through a proxy
        b = b.try_proxy_from_env(!is_local(&server));
        Client { server, agent: b.build(), token: None, max_attempts: 4, user_agent: user_agent.into() }
    }
    pub fn with_token(mut self, t: Option<String>) -> Self {
        self.token = t;
        self
    }

    fn build(&self, method: &str, path: &str, query: &[(&str, String)], headers: &[(&str, String)]) -> ureq::Request {
        let mut r = self.agent.request(method, &format!("{}{}", self.server, path));
        for (k, v) in query {
            r = r.query(k, v);
        }
        if let Some(t) = &self.token {
            r = r.set("Authorization", &format!("Bearer {t}"));
        }
        for (k, v) in headers {
            r = r.set(k, v);
        }
        r
    }

    fn decode(status: u16, retry_after: Option<u64>, body: &str, replayed: bool) -> Result<Envelope, ApiError> {
        let v: Value = serde_json::from_str(body).map_err(|_| ApiError { status, code: "DECODE".into(), message: format!("non-JSON response (HTTP {status})"), retryable: status >= 500, retry_after, details: Value::Null, request_id: None })?;
        let rid = v.get("request_id").and_then(|x| x.as_str()).map(String::from);
        if let Some(e) = v.get("error") {
            return Err(ApiError {
                status,
                code: e.get("code").and_then(|x| x.as_str()).unwrap_or("UNKNOWN").to_string(),
                message: e.get("message").and_then(|x| x.as_str()).unwrap_or("").to_string(),
                retryable: e.get("retryable").and_then(|x| x.as_bool()).unwrap_or(false),
                retry_after,
                details: e.get("details").cloned().unwrap_or(Value::Null),
                request_id: rid,
            });
        }
        if status >= 400 {
            return Err(ApiError { status, code: "HTTP".into(), message: format!("HTTP {status}"), retryable: status >= 500, retry_after, details: v, request_id: rid });
        }
        Ok(Envelope { data: v.get("data").cloned().unwrap_or(Value::Null), meta: v.get("meta").cloned().unwrap_or(json!({})), request_id: rid, status, replayed })
    }

    fn once(&self, method: &str, path: &str, query: &[(&str, String)], body: Option<&Value>, headers: &[(&str, String)]) -> Result<Envelope, ApiError> {
        let req = self.build(method, path, query, headers);
        let res = match body {
            Some(b) => req.send_json(b.clone()),
            None if method == "GET" || method == "DELETE" => req.call(),
            None => req.set("Content-Type", "application/json").send_string("{}"),
        };
        match res {
            Ok(r) => {
                let status = r.status();
                let replayed = r.header("Idempotent-Replayed").is_some();
                let ra = r.header("Retry-After").and_then(|x| x.parse().ok());
                let text = r.into_string().map_err(|e| ApiError::local("DECODE", e.to_string()))?;
                Self::decode(status, ra, &text, replayed)
            }
            Err(ureq::Error::Status(code, r)) => {
                let ra = r.header("Retry-After").and_then(|x| x.parse().ok());
                let text = r.into_string().unwrap_or_default();
                Self::decode(code, ra, &text, false)
            }
            Err(ureq::Error::Transport(t)) => Err(ApiError { status: 0, code: "TRANSPORT".into(), message: t.to_string(), retryable: true, retry_after: None, details: Value::Null, request_id: None }),
        }
    }

    /// Request with bounded exponential backoff + jitter. Mutating requests are retried
    /// only when they carry an Idempotency-Key (server-side dedupe), never blindly.
    pub fn request(&self, method: &str, path: &str, query: &[(&str, String)], body: Option<&Value>, headers: &[(&str, String)]) -> Result<Envelope, ApiError> {
        let idempotent = method == "GET" || headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("Idempotency-Key"));
        let mut attempt = 0;
        loop {
            attempt += 1;
            match self.once(method, path, query, body, headers) {
                Err(e) if e.retryable && idempotent && attempt < self.max_attempts => {
                    let base = 250u64 * (1 << (attempt - 1));
                    let jitter = rand::thread_rng().gen_range(0..=base / 2);
                    let wait = e.retry_after.map(|s| s.min(10) * 1000).unwrap_or(base + jitter).min(10_000);
                    std::thread::sleep(Duration::from_millis(wait));
                }
                other => return other,
            }
        }
    }
    pub fn get(&self, path: &str, query: &[(&str, String)]) -> Result<Envelope, ApiError> {
        self.request("GET", path, query, None, &[])
    }
    pub fn post(&self, path: &str, body: &Value) -> Result<Envelope, ApiError> {
        self.request("POST", path, &[], Some(body), &[])
    }
    pub fn post_idem(&self, path: &str, body: &Value, key: &str) -> Result<Envelope, ApiError> {
        self.request("POST", path, &[], Some(body), &[("Idempotency-Key", key.to_string())])
    }
    /// Raw GET for binary downloads. Returns (bytes, headers of interest).
    pub fn get_bytes(&self, path: &str) -> Result<(Vec<u8>, Option<String>), ApiError> {
        match self.build("GET", path, &[], &[]).call() {
            Ok(r) => {
                let sha = r.header("X-Content-SHA256").map(String::from);
                let mut buf = Vec::new();
                r.into_reader().take(512 * 1024 * 1024).read_to_end(&mut buf).map_err(|e| ApiError::local("IO", e.to_string()))?;
                Ok((buf, sha))
            }
            Err(ureq::Error::Status(code, r)) => Err(Self::decode(code, None, &r.into_string().unwrap_or_default(), false).err().unwrap_or(ApiError::local("HTTP", format!("HTTP {code}")))),
            Err(ureq::Error::Transport(t)) => Err(ApiError { status: 0, code: "TRANSPORT".into(), message: t.to_string(), retryable: true, retry_after: None, details: Value::Null, request_id: None }),
        }
    }
}

pub fn random_key(prefix: &str) -> String {
    let mut rng = rand::thread_rng();
    let s: String = (0..24).map(|_| char::from(b"abcdefghijklmnopqrstuvwxyz0123456789"[rng.gen_range(0..36)])).collect();
    format!("{prefix}{s}")
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn decodes_error_envelope_and_exit_codes() {
        let e = Client::decode(409, None, r#"{"request_id":"req_x","error":{"code":"LEASE_EXPIRED","message":"m","retryable":false,"details":{}}}"#, false).unwrap_err();
        assert_eq!(e.code, "LEASE_EXPIRED");
        assert_eq!(e.exit_code(), 6);
        let e = Client::decode(422, None, r#"{"request_id":"r","error":{"code":"APPROVAL_REQUIRED","message":"m","retryable":false,"details":{"approval_id":"apr_1"}}}"#, false).unwrap_err();
        assert_eq!(e.exit_code(), 12);
        let ok = Client::decode(200, None, r#"{"request_id":"r","data":{"a":1},"meta":{}}"#, false).unwrap();
        assert_eq!(ok.data["a"], 1);
        assert_eq!(ApiError::local("TRANSPORT", "x").exit_code(), 9);
    }
}
