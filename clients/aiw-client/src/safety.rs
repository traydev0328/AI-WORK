//! Safety helpers shared by CLI and Bridge.
use regex::Regex;
use sha2::{Digest, Sha256};
use std::sync::OnceLock;

fn patterns() -> &'static [Regex] {
    static P: OnceLock<Vec<Regex>> = OnceLock::new();
    P.get_or_init(|| {
        [
            r"AIW_(?:INV|KEY|AT|RT|REG|DEV|OWN|PAIR|TKT|MCP|OAC|DL)_[A-Za-z0-9_-]{16,}",
            r"gh[pousr]_[A-Za-z0-9]{30,}",
            r"github_pat_[A-Za-z0-9_]{40,}",
            r"sk-[A-Za-z0-9_-]{20,}",
            r"xox[abprs]-[A-Za-z0-9-]{10,}",
            r"AKIA[0-9A-Z]{16}",
            r"(?s)-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----",
            r"(?i)((?:password|passwd|secret|token|api[_-]?key)\s*[=:]\s*)[^\s\x22']{6,}",
            r"(Bearer\s)[A-Za-z0-9._~+/-]{16,}=*",
        ]
        .iter()
        .map(|p| Regex::new(p).expect("valid regex"))
        .collect()
    })
}

/// Best-effort secret masking. Detection is never assumed to be complete.
/// Returns masked text and number of replacements.
pub fn mask_count(text: &str, extra: &[&str]) -> (String, usize) {
    let mut out = text.to_string();
    let mut n = 0usize;
    for s in extra {
        if s.len() >= 6 && out.contains(s) {
            n += out.matches(s).count();
            out = out.replace(s, "«masked»");
        }
    }
    for (i, re) in patterns().iter().enumerate() {
        let c = re.find_iter(&out).count();
        if c == 0 {
            continue;
        }
        n += c;
        // patterns 7/8 keep their prefix group
        out = if i >= 7 { re.replace_all(&out, "${1}«masked»").into_owned() } else { re.replace_all(&out, "«masked»").into_owned() };
    }
    (out, n)
}
pub fn mask(text: &str) -> String {
    mask_count(text, &[]).0
}

pub fn sha256_hex(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}

/// Mirrors `normalizeWorkspacePath` in packages/protocol (server is authoritative).
pub fn normalize_workspace_path(input: &str) -> Result<String, String> {
    if input.is_empty() || input.len() > 1024 {
        return Err("path is empty or too long".into());
    }
    if input.chars().any(|c| (c as u32) < 0x20 || c as u32 == 0x7f) {
        return Err("path contains control characters".into());
    }
    let b = input.as_bytes();
    if input.starts_with('/') || input.starts_with('\\') || input.starts_with('~') || (b.len() >= 2 && b[1] == b':' && b[0].is_ascii_alphabetic()) {
        return Err("absolute paths are not allowed".into());
    }
    let mut out: Vec<&str> = Vec::new();
    let replaced = input.replace('\\', "/");
    for raw in replaced.split('/') {
        if raw.is_empty() || raw == "." {
            continue;
        }
        if raw == ".." {
            return Err("path traversal is not allowed".into());
        }
        if raw.contains(':') || raw.chars().any(|c| "<>\"|?*".contains(c)) {
            return Err("reserved characters in path".into());
        }
        if raw.ends_with('.') || raw.ends_with(' ') {
            return Err("segment ends with dot or space".into());
        }
        let stem = raw.split('.').next().unwrap_or("").to_ascii_lowercase();
        let reserved = ["con", "prn", "aux", "nul"].contains(&stem.as_str())
            || ((stem.starts_with("com") || stem.starts_with("lpt")) && stem.len() == 4 && stem.as_bytes()[3].is_ascii_digit());
        if reserved {
            return Err("reserved device name".into());
        }
        out.push(raw);
    }
    if out.is_empty() {
        return Err("path is empty".into());
    }
    // `out` borrows from `replaced`; build owned string before it drops
    Ok(out.join("/"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn masks_known_formats() {
        let (t, n) = mask_count("token=AIW_AT_abcdefghijklmnopqrstuvwxyz0123 ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa password: hunter2222 Bearer abcdefghijklmnopqrstuvwxyz", &[]);
        assert!(!t.contains("AIW_AT_abc"), "{t}");
        assert!(!t.contains("ghp_aaa"));
        assert!(!t.contains("hunter2222"));
        assert!(t.contains("Bearer «masked»"));
        assert!(n >= 4);
        let (t2, _) = mask_count("value=supersecretvalue123", &["supersecretvalue123"]);
        assert!(!t2.contains("supersecret"));
    }
    #[test]
    fn rejects_unsafe_paths() {
        for p in ["../etc/passwd", "/etc/passwd", "C:\\Windows", "a/../../b", "a/CON", "a/x.txt:ads", "a/b.", "~/.ssh", "a\u{0}b", "\\\\srv\\share"] {
            assert!(normalize_workspace_path(p).is_err(), "{p}");
        }
        assert_eq!(normalize_workspace_path("./src//app\\main.ts").unwrap(), "src/app/main.ts");
    }
    #[test]
    fn sha() {
        assert_eq!(sha256_hex(b"abc"), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
    }
}
