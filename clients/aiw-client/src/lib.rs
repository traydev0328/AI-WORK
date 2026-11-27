//! Shared client library for PROJECT AI WORKSTATION Rust clients (aiw CLI, PC Bridge).
//!
//! - `Client`: JSON envelope HTTP client with stable error codes, bounded retry
//!   (backoff + jitter) only for retryable *and* idempotent requests.
//! - `store`: credentials in the OS credential store (keyring), with an explicit,
//!   reported 0600-file fallback when no keyring backend is available.
//! - `safety`: secret masking, workspace path normalisation, SHA-256 helpers.

pub mod http;
pub mod safety;
pub mod store;

pub use http::{ApiError, Client, Envelope};
pub use safety::{mask, normalize_workspace_path, sha256_hex};
pub use store::{CredentialStore, StoreKind};

pub const CLIENT_VERSION: &str = env!("CARGO_PKG_VERSION");
