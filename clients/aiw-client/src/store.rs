//! Credential storage. Preference: OS credential store (Windows Credential Manager,
//! macOS Keychain, Linux kernel keyutils). If none works, falls back to a file with
//! 0600 permissions and *reports* that fact (StoreKind::File) — never silently.
use serde_json::Value;
use std::fs;
use std::path::PathBuf;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StoreKind {
    Keyring,
    File(String),
}
impl std::fmt::Display for StoreKind {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            StoreKind::Keyring => write!(f, "os-keyring"),
            StoreKind::File(why) => write!(f, "file-0600 (keyring unavailable: {why})"),
        }
    }
}

pub struct CredentialStore {
    service: String,
    account: String,
    dir: PathBuf,
}

impl CredentialStore {
    pub fn new(service: &str, account: &str, dir: PathBuf) -> Self {
        CredentialStore { service: service.into(), account: account.into(), dir }
    }
    fn file(&self) -> PathBuf {
        let safe: String = self.account.chars().map(|c| if c.is_ascii_alphanumeric() { c } else { '_' }).collect();
        self.dir.join(format!("credentials-{safe}.json"))
    }
    /// Linux kernel keyutils (the only dependency-free Linux backend) keeps secrets in the
    /// *session* keyring, which is volatile (often per-process in containers/services), so on
    /// Linux the default is the reported 0600 file store; set AIW_CREDENTIAL_STORE=keyring to opt in.
    /// Windows Credential Manager and macOS Keychain are used by default.
    fn force_file() -> bool {
        match std::env::var("AIW_CREDENTIAL_STORE").ok().as_deref() {
            Some("file") => true,
            Some("keyring") => false,
            _ => cfg!(target_os = "linux"),
        }
    }
    fn file_reason() -> String {
        match std::env::var("AIW_CREDENTIAL_STORE").ok().as_deref() {
            Some("file") => "AIW_CREDENTIAL_STORE=file".into(),
            _ => "Linux session keyring is volatile; set AIW_CREDENTIAL_STORE=keyring to opt in".into(),
        }
    }

    pub fn save(&self, v: &Value) -> anyhow::Result<StoreKind> {
        let text = serde_json::to_string(v)?;
        if !Self::force_file() {
            match keyring::Entry::new(&self.service, &self.account).and_then(|e| e.set_password(&text).map(|_| e)) {
                Ok(e) => {
                    // verify round trip (some backends accept writes but cannot read back)
                    if e.get_password().ok().as_deref() == Some(text.as_str()) {
                        let _ = fs::remove_file(self.file());
                        return Ok(StoreKind::Keyring);
                    }
                }
                Err(err) => return self.save_file(&text, err.to_string()),
            }
            return self.save_file(&text, "keyring read-back failed".into());
        }
        self.save_file(&text, Self::file_reason())
    }
    fn save_file(&self, text: &str, why: String) -> anyhow::Result<StoreKind> {
        fs::create_dir_all(&self.dir)?;
        let p = self.file();
        let tmp = p.with_extension("tmp");
        fs::write(&tmp, text)?;
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&tmp, fs::Permissions::from_mode(0o600))?;
        }
        fs::rename(&tmp, &p)?;
        Ok(StoreKind::File(why))
    }
    pub fn load(&self) -> Option<(Value, StoreKind)> {
        if !Self::force_file() {
            if let Ok(e) = keyring::Entry::new(&self.service, &self.account) {
                if let Ok(t) = e.get_password() {
                    if let Ok(v) = serde_json::from_str(&t) {
                        return Some((v, StoreKind::Keyring));
                    }
                }
            }
        }
        let t = fs::read_to_string(self.file()).ok()?;
        Some((serde_json::from_str(&t).ok()?, StoreKind::File(Self::file_reason())))
    }
    pub fn delete(&self) {
        if let Ok(e) = keyring::Entry::new(&self.service, &self.account) {
            let _ = e.delete_credential();
        }
        let _ = fs::remove_file(self.file());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn file_fallback_roundtrip_is_0600() {
        std::env::set_var("AIW_CREDENTIAL_STORE", "file");
        let d = tempfile::tempdir().unwrap();
        let s = CredentialStore::new("aiw-test", "acct", d.path().to_path_buf());
        let k = s.save(&serde_json::json!({"a": "b"})).unwrap();
        assert!(matches!(k, StoreKind::File(_)));
        assert_eq!(s.load().unwrap().0["a"], "b");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let m = fs::metadata(s.file()).unwrap().permissions().mode() & 0o777;
            assert_eq!(m, 0o600);
        }
        s.delete();
        assert!(s.load().is_none());
    }
}
