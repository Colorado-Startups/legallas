//! Open-source Linux desktop shell for Legallas backed by `character-kit-core`.
//!
//! Native provider tokens stay in Rust memory and OS keychain entries prefixed with
//! `__character_kit_` (`cf_token` and `gh_token`) and are never exposed to the webview.

use std::{
    collections::{HashMap, HashSet},
    fmt,
    sync::{Arc, Mutex},
    time::{Duration, SystemTime, UNIX_EPOCH},
};

use character_kit_core::{
    approval::{ApprovalGate, ApprovalView},
    bundle::Bundle,
    cloudflare, files,
    github::{self, GitHubAuth, PollStatus, PublicDevicePrompt},
    net::{self, AuditFetchResult, HostAllowlist, HttpBridgeRequest, HttpBridgeResponse},
    oauth::{self, Flow, Provider, SignInSlot, Token},
    secrets::{AllowlistStore, SecretError, SecretStore},
    state::StateStore,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tauri::{
    AppHandle, Manager, RunEvent, Runtime, State, WebviewUrl, WebviewWindow, WebviewWindowBuilder,
    WindowEvent,
};
use tauri_plugin_dialog::{Dialog, DialogExt};
use tauri_plugin_opener::{Opener, OpenerExt};

const HTTP_TIMEOUT: Duration = Duration::from_secs(30);
const OAUTH_WAIT_TIMEOUT: Duration = Duration::from_secs(300);
const APPROVAL_TIMEOUT: Duration = Duration::from_secs(300);
const HEALTH_WAIT_TRIES: u32 = 30;
const HEALTH_WAIT_GAP: Duration = Duration::from_secs(4);
const CF_TOKEN_KEY: &str = "__character_kit_cf_token";
const GH_TOKEN_KEY: &str = "__character_kit_gh_token";

/// Key prefix reserved for internal native provider session persistence in OS keychain storage.
pub const RESERVED_SECRET_PREFIX: &str = "__character_kit_";

/// OS credential manager backend powered by `keyring` (`Secret Service` on Linux, `Keychain` on macOS).
#[derive(Debug, Default)]
pub struct KeyringStore;

impl SecretStore for KeyringStore {
    fn get(&self, service: &str, key: &str) -> Result<Option<String>, SecretError> {
        let entry =
            keyring::Entry::new(service, key).map_err(|e| SecretError::Backend(e.to_string()))?;
        match entry.get_password() {
            Ok(val) => Ok(Some(val)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(err) => Err(SecretError::Backend(err.to_string())),
        }
    }

    fn has(&self, service: &str, key: &str) -> Result<bool, SecretError> {
        self.get(service, key).map(|found| found.is_some())
    }

    fn set(&self, service: &str, key: &str, value: &str) -> Result<(), SecretError> {
        let entry =
            keyring::Entry::new(service, key).map_err(|e| SecretError::Backend(e.to_string()))?;
        entry
            .set_password(value)
            .map_err(|e| SecretError::Backend(e.to_string()))
    }

    fn delete(&self, service: &str, key: &str) -> Result<(), SecretError> {
        let entry =
            keyring::Entry::new(service, key).map_err(|e| SecretError::Backend(e.to_string()))?;
        match entry.delete_credential() {
            Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
            Err(err) => Err(SecretError::Backend(err.to_string())),
        }
    }
}

/// Wrapper allowing shared trait-object backends inside [`AllowlistStore`] and native session storage.
#[derive(Clone)]
pub struct SharedStore(pub Arc<dyn SecretStore>);

impl SecretStore for SharedStore {
    fn get(&self, service: &str, key: &str) -> Result<Option<String>, SecretError> {
        self.0.get(service, key)
    }

    fn has(&self, service: &str, key: &str) -> Result<bool, SecretError> {
        self.0.has(service, key)
    }

    fn set(&self, service: &str, key: &str, value: &str) -> Result<(), SecretError> {
        self.0.set(service, key, value)
    }

    fn delete(&self, service: &str, key: &str) -> Result<(), SecretError> {
        self.0.delete(service, key)
    }
}

/// Runtime configuration for the Legallas Linux desktop shell.
#[derive(Clone)]
pub struct ShellConfig {
    pub app_name: String,
    pub service_id: String,
    pub writable_secrets: Vec<String>,
    pub readable_secrets: Vec<String>,
    pub cf_provider: Option<Provider>,
    pub gh_client_id: Option<String>,
    pub oauth_providers: HashMap<String, Provider>,
    pub allowed_http_hosts: Vec<String>,
    pub allowed_save_extensions: Vec<String>,
    pub bundle_json: Option<String>,
    pub approval_path: String,
    pub state_filename: String,
    pub user_agent: String,
}

impl fmt::Debug for ShellConfig {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("ShellConfig")
            .field("app_name", &self.app_name)
            .field("service_id", &self.service_id)
            .field("writable_secrets", &self.writable_secrets)
            .field("readable_secrets", &self.readable_secrets)
            .field("has_cf_provider", &self.cf_provider.is_some())
            .field("has_gh_client_id", &self.gh_client_id.is_some())
            .field("oauth_provider_count", &self.oauth_providers.len())
            .field("allowed_http_hosts", &self.allowed_http_hosts)
            .field("allowed_save_extensions", &self.allowed_save_extensions)
            .field("bundle_bytes", &self.bundle_json.as_ref().map(String::len))
            .field("approval_path", &self.approval_path)
            .field("state_filename", &self.state_filename)
            .field("user_agent", &self.user_agent)
            .finish()
    }
}

impl ShellConfig {
    /// Returns the default open-source Legallas desktop shell configuration.
    pub fn legallas_default() -> Self {
        let cf_provider = option_env!("LEGALLAS_CF_CLIENT_ID")
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(Provider::cloudflare);
        let gh_client_id = option_env!("LEGALLAS_GH_CLIENT_ID")
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(ToOwned::to_owned);
        Self {
            app_name: String::from("Legallas"),
            service_id: String::from("org.coloradostartups.legallas"),
            writable_secrets: vec![
                String::from("legallas-room-secret"),
                String::from("legallas-mcp-token"),
                String::from("legallas-control-prefix"),
            ],
            readable_secrets: vec![String::from("legallas-control-prefix")],
            cf_provider,
            gh_client_id,
            oauth_providers: HashMap::new(),
            allowed_http_hosts: vec![
                String::from("api.cloudflare.com"),
                String::from("api.github.com"),
            ],
            allowed_save_extensions: vec![
                String::from("json"),
                String::from("zip"),
                String::from("txt"),
                String::from("md"),
            ],
            bundle_json: None,
            approval_path: String::from("approve.html"),
            state_filename: String::from("legallas-desktop-state.json"),
            user_agent: format!("legallas-desktop/{}", env!("CARGO_PKG_VERSION")),
        }
    }

    /// Validates identifiers, readable/writable secret subset invariant, paths, and optional bundle.
    pub fn validate(&self) -> Result<(), String> {
        if self.app_name.trim().is_empty() {
            return Err(String::from("ShellConfig.app_name cannot be empty"));
        }
        if self.service_id.trim().is_empty() {
            return Err(String::from("ShellConfig.service_id cannot be empty"));
        }
        if self.user_agent.trim().is_empty() {
            return Err(String::from("ShellConfig.user_agent cannot be empty"));
        }
        for key in self
            .writable_secrets
            .iter()
            .chain(self.readable_secrets.iter())
        {
            if key.trim().starts_with(RESERVED_SECRET_PREFIX) {
                return Err(format!(
                    "Secret key prefix {RESERVED_SECRET_PREFIX} is reserved for native sessions"
                ));
            }
        }
        for key in &self.readable_secrets {
            if !self.writable_secrets.iter().any(|w| w == key) {
                return Err(format!(
                    "readable_secrets key {key} must also be listed in writable_secrets"
                ));
            }
        }
        let clean_approval = self.approval_path.trim();
        let rel = files::validate_relative_path(clean_approval).map_err(|e| e.to_string())?;
        if rel.extension().and_then(|e| e.to_str()) != Some("html") {
            return Err(String::from(
                "ShellConfig.approval_path must end with .html",
            ));
        }
        files::validate_save_name(&self.state_filename, &["json"]).map_err(|e| e.to_string())?;
        if let Some(raw) = self.bundle_json.as_deref() {
            Bundle::from_json(raw).map_err(|e| format!("Invalid bundled Worker artifact: {e}"))?;
        }
        Ok(())
    }
}

#[derive(Serialize, Deserialize)]
struct StoredToken {
    secret: String,
    refresh_secret: Option<String>,
    expires_at_unix: u64,
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or(Duration::ZERO)
        .as_secs()
}

/// Pending loopback OAuth flow stored natively per external provider ID.
#[derive(Default)]
pub struct PendingOAuth {
    pub slot: SignInSlot,
    pub generation: u64,
    pub flow: Option<Flow>,
    pub cancel_rx: Option<tokio::sync::oneshot::Receiver<()>>,
}

/// Shared Tauri-managed shell state. Tokens remain strictly in Rust memory and native keychain entries.
pub struct ShellState {
    pub config: ShellConfig,
    pub secrets: AllowlistStore<SharedStore>,
    provider_store: SharedStore,
    pub readable_secrets: HashSet<String>,
    pub cf_slot: SignInSlot,
    pub cf_token: Mutex<Option<Token>>,
    pub gh_auth: GitHubAuth,
    gh_store_lock: Mutex<()>,
    pub oauth_pending: Mutex<HashMap<String, PendingOAuth>>,
    pub oauth_tokens: Mutex<HashMap<String, Token>>,
    pub approval: ApprovalGate,
    pub http_allowlist: HostAllowlist,
    pub http: reqwest::Client,
}

impl ShellState {
    /// Initializes managed shell state backed by the OS keychain ([`KeyringStore`]).
    pub fn new(config: ShellConfig) -> Result<Self, String> {
        Self::with_shared_store(config, Arc::new(KeyringStore))
    }

    /// Initializes managed shell state using a shared [`SecretStore`] backend and restores valid sessions.
    pub fn with_shared_store(
        config: ShellConfig,
        store: Arc<dyn SecretStore>,
    ) -> Result<Self, String> {
        config.validate()?;
        let http = reqwest::Client::builder()
            .timeout(HTTP_TIMEOUT)
            .build()
            .map_err(|e| format!("Failed to initialize HTTP client: {e}"))?;
        let shared = SharedStore(store);
        let secrets = AllowlistStore::new(shared.clone(), &config.writable_secrets);
        let readable_secrets = config.readable_secrets.iter().cloned().collect();
        let http_allowlist = HostAllowlist::new(&config.allowed_http_hosts);
        let state = Self {
            config,
            secrets,
            provider_store: shared,
            readable_secrets,
            cf_slot: SignInSlot::new(),
            cf_token: Mutex::new(None),
            gh_auth: GitHubAuth::new(),
            gh_store_lock: Mutex::new(()),
            oauth_pending: Mutex::new(HashMap::new()),
            oauth_tokens: Mutex::new(HashMap::new()),
            approval: ApprovalGate::new(),
            http_allowlist,
            http,
        };
        if let Some(cf) = state.load_persisted_token(CF_TOKEN_KEY) {
            *state.cf_token.lock().unwrap_or_else(|e| e.into_inner()) = Some(cf);
        }
        if let Some(gh) = state.load_persisted_token(GH_TOKEN_KEY) {
            state.gh_auth.restore_token(gh);
        }
        Ok(state)
    }

    fn load_persisted_token(&self, key: &str) -> Option<Token> {
        let raw = self
            .provider_store
            .get(&self.config.service_id, key)
            .ok()
            .flatten()?;
        let Ok(stored) = serde_json::from_str::<StoredToken>(&raw) else {
            let _ = self.provider_store.delete(&self.config.service_id, key);
            return None;
        };
        let remaining = stored.expires_at_unix.saturating_sub(now_unix_secs());
        if remaining == 0 {
            let _ = self.provider_store.delete(&self.config.service_id, key);
            return None;
        }
        Some(Token::from_remaining(
            stored.secret,
            stored.refresh_secret,
            remaining,
        ))
    }

    fn persist_token_fields(
        &self,
        key: &str,
        secret: &str,
        refresh: Option<&str>,
        remaining_secs: u64,
    ) {
        if remaining_secs == 0 {
            let _ = self.provider_store.delete(&self.config.service_id, key);
            return;
        }
        let entry = StoredToken {
            secret: secret.to_owned(),
            refresh_secret: refresh.map(ToOwned::to_owned),
            expires_at_unix: now_unix_secs().saturating_add(remaining_secs),
        };
        if let Ok(json) = serde_json::to_string(&entry) {
            let _ = self.provider_store.set(&self.config.service_id, key, &json);
        }
    }

    /// Persists the active Cloudflare OAuth token under a native-only keychain slot.
    pub fn persist_cf_token(&self, token: &Token) {
        let Some(bearer) = token.bearer() else {
            let _ = self.clear_cf_token();
            return;
        };
        self.persist_token_fields(
            CF_TOKEN_KEY,
            bearer,
            token.refresh_token(),
            token.remaining_secs(),
        );
    }

    /// Clears any persisted Cloudflare OAuth token from native keychain storage.
    pub fn clear_cf_token(&self) -> Result<(), String> {
        self.provider_store
            .delete(&self.config.service_id, CF_TOKEN_KEY)
            .map_err(|e| e.to_string())
    }

    /// Persists the active GitHub App token under a native-only keychain slot, serialized with disconnect.
    pub fn persist_gh_token(&self) {
        let _guard = self.gh_store_lock.lock().unwrap_or_else(|e| e.into_inner());
        if let Some((secret, refresh, remaining)) = self.gh_auth.export_token_snapshot() {
            self.persist_token_fields(GH_TOKEN_KEY, &secret, refresh.as_deref(), remaining);
        }
    }

    /// Clears the in-memory and persisted GitHub App session atomically and propagates keychain errors.
    pub fn disconnect_gh(&self) -> Result<(), String> {
        let _guard = self.gh_store_lock.lock().unwrap_or_else(|e| e.into_inner());
        self.gh_auth.disconnect();
        self.clear_gh_token()
    }

    /// Clears any persisted GitHub App token from native keychain storage.
    pub fn clear_gh_token(&self) -> Result<(), String> {
        self.provider_store
            .delete(&self.config.service_id, GH_TOKEN_KEY)
            .map_err(|e| e.to_string())
    }

    /// Returns a current Cloudflare bearer token from memory.
    pub fn cf_bearer(&self) -> Result<String, String> {
        let guard = self.cf_token.lock().unwrap_or_else(|e| e.into_inner());
        let Some(token) = guard.as_ref() else {
            return Err(String::from("Connect Cloudflare first"));
        };
        token
            .bearer()
            .map(ToOwned::to_owned)
            .ok_or_else(|| String::from("Cloudflare session expired; reconnect Cloudflare first"))
    }

    /// Returns a current GitHub App bearer token from memory.
    pub fn gh_bearer(&self) -> Result<String, String> {
        self.gh_auth.bearer().map_err(|e| e.to_string())
    }

    /// Opens an isolated `approve-*` window showing `payload` and waits for explicit approval.
    pub async fn request_approval<R: Runtime>(
        &self,
        app: &AppHandle<R>,
        title: &str,
        payload: &Value,
    ) -> Result<(), String> {
        let pretty = serde_json::to_string_pretty(payload).map_err(|e| e.to_string())?;
        let ticket = self.approval.open(pretty);
        let label = ticket.label.clone();

        let approval_url = self.config.approval_path.trim().to_owned();
        let win = WebviewWindowBuilder::new(app, &label, WebviewUrl::App(approval_url.into()))
            .title(title)
            .inner_size(520.0, 440.0)
            .resizable(false)
            .build()
            .map_err(|e| {
                self.approval.cancel(&label);
                e.to_string()
            })?;
        let _ = win.set_focus();

        let wait_res = tokio::time::timeout(APPROVAL_TIMEOUT, ticket.receiver).await;
        let approved = matches!(wait_res, Ok(Ok(true)));
        if !approved {
            self.approval.cancel(&label);
            if let Some(open_win) = app.get_webview_window(&label) {
                let _ = open_win.close();
            }
            return Err(String::from("Operation approval cancelled or timed out"));
        }
        Ok(())
    }
}

/// Returns `true` only when `label` identifies a dedicated `approve-*` approval window.
pub fn is_approval_window_label(label: &str) -> bool {
    label.starts_with("approve-") && label.len() > "approve-".len()
}

fn require_approval_window<R: Runtime>(window: &WebviewWindow<R>) -> Result<String, String> {
    let label = window.label();
    if !is_approval_window_label(label) {
        return Err(format!("{label} is not an approval window"));
    }
    Ok(label.to_owned())
}

fn connect_err_msg(err: oauth::ConnectError) -> String {
    match err {
        oauth::ConnectError::Denied => String::from("Sign-in permission was declined"),
        oauth::ConnectError::Refused(msg)
        | oauth::ConnectError::Network(msg)
        | oauth::ConnectError::Local(msg) => msg,
        oauth::ConnectError::TimedOut => String::from("Sign-in timed out before answering"),
        oauth::ConnectError::Cancelled => String::from("Sign-in was cancelled"),
    }
}

/// Request payload for `cf_deploy`. Worker code always comes from bundled `config.bundle_json`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CfDeployRequest {
    pub account_id: Option<String>,
    pub subdomain: Option<String>,
    pub script_name: String,
    #[serde(default)]
    pub d1_name: Option<String>,
    #[serde(default)]
    pub secret_keys: Vec<String>,
    #[serde(default)]
    pub adding_crons: usize,
}

/// Result returned by `cf_deploy` after health check confirmation.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CfDeployResult {
    pub account_id: String,
    pub script_name: String,
    pub worker_url: String,
    pub d1_id: Option<String>,
    pub applied_secrets: Vec<String>,
}

/// Request payload for `gh_create_repo`.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GhCreateRepoRequest {
    pub owner: Option<String>,
    pub name: String,
    pub description: String,
    #[serde(default)]
    pub branch: Option<String>,
    #[serde(default)]
    pub commit_message: Option<String>,
    #[serde(default)]
    pub files: Vec<github::SeedFile>,
    #[serde(default)]
    pub enable_actions_pr: bool,
}

/// Result returned by `gh_create_repo`.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GhCreateRepoResult {
    pub repo: github::RepoInfo,
    pub commit_sha: Option<String>,
}

/// Tauri IPC commands isolated per capability window (`main` vs `approve-*`).
pub mod commands {
    use super::*;

    #[tauri::command]
    pub async fn secret_has(key: String, state: State<'_, ShellState>) -> Result<bool, String> {
        state
            .secrets
            .has(&state.config.service_id, &key)
            .map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub async fn secret_set(
        key: String,
        value: String,
        state: State<'_, ShellState>,
    ) -> Result<(), String> {
        state
            .secrets
            .set(&state.config.service_id, &key, &value)
            .map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub async fn secret_delete(key: String, state: State<'_, ShellState>) -> Result<(), String> {
        state
            .secrets
            .delete(&state.config.service_id, &key)
            .map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub async fn secret_clear_all(state: State<'_, ShellState>) -> Result<(), String> {
        for key in &state.config.writable_secrets {
            state
                .secrets
                .delete(&state.config.service_id, key)
                .map_err(|e| e.to_string())?;
        }
        Ok(())
    }

    #[tauri::command]
    pub async fn secret_get(
        key: String,
        state: State<'_, ShellState>,
    ) -> Result<Option<String>, String> {
        if !state.readable_secrets.contains(&key) {
            return Err(format!("{key} is not in the readable secrets subset"));
        }
        state
            .secrets
            .get(&state.config.service_id, &key)
            .map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub fn approve_ready<R: Runtime>(
        window: WebviewWindow<R>,
        state: State<'_, ShellState>,
    ) -> Result<ApprovalView, String> {
        let label = require_approval_window(&window)?;
        state
            .approval
            .view(&label)
            .ok_or_else(|| String::from("No pending approval payload for this window"))
    }

    #[tauri::command]
    pub fn approve_answer<R: Runtime>(
        window: WebviewWindow<R>,
        approved: bool,
        digest: String,
        state: State<'_, ShellState>,
    ) -> Result<bool, String> {
        let label = require_approval_window(&window)?;
        let accepted = state.approval.answer_with_digest(&label, approved, &digest);
        if !accepted {
            return Err(String::from("Approval digest mismatch or expired prompt"));
        }
        let _ = window.close();
        Ok(true)
    }

    #[tauri::command]
    pub async fn cf_connect<R: Runtime>(
        app: AppHandle<R>,
        state: State<'_, ShellState>,
    ) -> Result<bool, String> {
        if app.try_state::<Opener<R>>().is_none() {
            return Err(String::from(
                "tauri-plugin-opener must be registered on the host app",
            ));
        }
        let provider = state
            .config
            .cf_provider
            .clone()
            .ok_or_else(|| String::from("Cloudflare OAuth provider is not configured"))?;
        let (generation, cancel_rx) = state.cf_slot.begin();
        let flow = Flow::begin(provider, &state.config.app_name)
            .await
            .map_err(|e| {
                state.cf_slot.cancel();
                connect_err_msg(e)
            })?;
        if let Err(err) = app.opener().open_url(&flow.url, None::<&str>) {
            state.cf_slot.cancel();
            return Err(err.to_string());
        }
        let token = flow
            .finish(&state.http, OAUTH_WAIT_TIMEOUT, cancel_rx)
            .await
            .map_err(connect_err_msg)?;
        let mut guard = state.cf_token.lock().unwrap_or_else(|e| e.into_inner());
        if !state.cf_slot.is_current(generation) {
            return Err(String::from("Cloudflare sign-in was cancelled"));
        }
        state.persist_cf_token(&token);
        *guard = Some(token);
        Ok(true)
    }

    #[tauri::command]
    pub async fn cf_disconnect(state: State<'_, ShellState>) -> Result<(), String> {
        state.cf_slot.cancel();
        let (token, clear_res) = {
            let mut guard = state.cf_token.lock().unwrap_or_else(|e| e.into_inner());
            let taken = guard.take();
            let res = state.clear_cf_token();
            (taken, res)
        };
        if let (Some(tok), Some(provider)) = (token, state.config.cf_provider.clone())
            && let Some(bearer) = tok.bearer()
        {
            let _ = oauth::revoke(&state.http, &provider, bearer).await;
        }
        clear_res
    }

    #[tauri::command]
    pub async fn cf_accounts(
        state: State<'_, ShellState>,
    ) -> Result<Vec<cloudflare::Account>, String> {
        let bearer = state.cf_bearer()?;
        let api = cloudflare::Api::new(&state.http, &bearer);
        api.accounts().await.map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub async fn cf_deploy<R: Runtime>(
        app: AppHandle<R>,
        state: State<'_, ShellState>,
        req: CfDeployRequest,
    ) -> Result<CfDeployResult, String> {
        let bundle_raw = state
            .config
            .bundle_json
            .as_deref()
            .ok_or_else(|| String::from("No verified Worker bundle configured for this app"))?;
        let bundle = Bundle::from_json(bundle_raw).map_err(|e| e.to_string())?;
        let clean_script =
            cloudflare::validate_script_name(&req.script_name).map_err(|e| e.to_string())?;

        let mut secret_pairs: Vec<(String, String)> = Vec::new();
        for key in &req.secret_keys {
            cloudflare::validate_secret_name(key).map_err(|e| e.to_string())?;
            let val = state
                .secrets
                .get(&state.config.service_id, key)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("Secret {key} is not set yet"))?;
            secret_pairs.push((key.clone(), val));
        }

        let bearer = state.cf_bearer()?;
        let api = cloudflare::Api::new(&state.http, &bearer);
        let acct = match req
            .account_id
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(id) => cloudflare::validate_account_id(id)
                .map_err(|e| e.to_string())?
                .to_owned(),
            None => api
                .account_for_subdomain(req.subdomain.as_deref())
                .await
                .map_err(|e| e.to_string())?,
        };
        let clean_d1_name = req
            .d1_name
            .as_deref()
            .map(cloudflare::validate_d1_name)
            .transpose()
            .map_err(|e| e.to_string())?;
        bundle
            .form_with_d1_binding(
                clean_d1_name
                    .as_ref()
                    .map(|_| "00000000-0000-4000-8000-000000000000"),
            )
            .map_err(|e| e.to_string())?;
        let exists = api
            .script_exists(&acct, &clean_script)
            .await
            .map_err(|e| e.to_string())?;
        let existing_d1 = match clean_d1_name.as_deref() {
            Some(name) => api.find_d1(&acct, name).await.map_err(|e| e.to_string())?,
            None => None,
        };
        let adding_d1 = clean_d1_name.is_some() && existing_d1.is_none();
        let limits = api
            .check_free_plan_limits(&acct, !exists, adding_d1, req.adding_crons)
            .await
            .map_err(|e| e.to_string())?;

        let secret_names: Vec<&str> = secret_pairs.iter().map(|(k, _)| k.as_str()).collect();
        let summary = json!({
            "action": "cf_deploy",
            "accountId": acct,
            "scriptName": clean_script,
            "manifestSha256": bundle.manifest_sha256,
            "replacesExistingWorker": exists,
            "d1DatabaseName": clean_d1_name,
            "d1BindingName": clean_d1_name.as_ref().map(|_| bundle.d1_binding_name()),
            "reusesExistingD1": existing_d1.is_some(),
            "migrationCount": bundle.migrations.len(),
            "secretNames": secret_names,
            "warnings": limits.warnings,
        });
        state
            .request_approval(&app, "Approve Cloudflare Deploy", &summary)
            .await?;

        let fresh_bearer = state.cf_bearer()?;
        let api = cloudflare::Api::new(&state.http, &fresh_bearer);

        let (d1_id, d1_plan) = match clean_d1_name.as_deref() {
            Some(name) => {
                let db = api
                    .ensure_d1_database(&acct, name)
                    .await
                    .map_err(|e| e.to_string())?;
                (Some(db.uuid), bundle.migration_plan())
            }
            None => (None, Vec::new()),
        };

        let (content_type, body) = bundle
            .form_with_d1_binding(d1_id.as_deref())
            .map_err(|e| e.to_string())?;
        if let Some(ref uuid) = d1_id
            && !d1_plan.is_empty()
        {
            api.apply_d1_migrations(&acct, uuid, &d1_plan)
                .await
                .map_err(|e| e.to_string())?;
        }
        api.upload_script(&acct, &clean_script, &content_type, body)
            .await
            .map_err(|e| e.to_string())?;

        let pair_refs: Vec<(&str, &str)> = secret_pairs
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
        let applied_secrets = if pair_refs.is_empty() {
            Vec::new()
        } else {
            api.set_secrets(&acct, &clean_script, &pair_refs)
                .await
                .map_err(|e| cloudflare::half_done("app-secret")(e).to_string())?
        };

        let worker_url = api
            .enable_subdomain(&acct, &clean_script)
            .await
            .map_err(|e| cloudflare::half_done("address")(e).to_string())?;

        cloudflare::wait_for_health(
            &state.http,
            &worker_url,
            "/api/health",
            None,
            HEALTH_WAIT_TRIES,
            HEALTH_WAIT_GAP,
        )
        .await?;

        Ok(CfDeployResult {
            account_id: acct,
            script_name: clean_script,
            worker_url,
            d1_id,
            applied_secrets,
        })
    }

    #[tauri::command]
    pub async fn cf_set_secrets<R: Runtime>(
        app: AppHandle<R>,
        state: State<'_, ShellState>,
        account_id: String,
        script_name: String,
        secret_keys: Vec<String>,
    ) -> Result<Vec<String>, String> {
        let acct = cloudflare::validate_account_id(&account_id)
            .map_err(|e| e.to_string())?
            .to_owned();
        let clean_script =
            cloudflare::validate_script_name(&script_name).map_err(|e| e.to_string())?;
        let mut secret_pairs: Vec<(String, String)> = Vec::new();
        for key in &secret_keys {
            cloudflare::validate_secret_name(key).map_err(|e| e.to_string())?;
            let val = state
                .secrets
                .get(&state.config.service_id, key)
                .map_err(|e| e.to_string())?
                .ok_or_else(|| format!("Secret {key} is not set yet"))?;
            secret_pairs.push((key.clone(), val));
        }
        let key_names: Vec<&str> = secret_pairs.iter().map(|(k, _)| k.as_str()).collect();
        let summary = json!({
            "action": "cf_set_secrets",
            "accountId": acct,
            "scriptName": clean_script,
            "secretNames": key_names,
        });
        state
            .request_approval(&app, "Approve Worker Secrets", &summary)
            .await?;

        let bearer = state.cf_bearer()?;
        let api = cloudflare::Api::new(&state.http, &bearer);
        let pair_refs: Vec<(&str, &str)> = secret_pairs
            .iter()
            .map(|(k, v)| (k.as_str(), v.as_str()))
            .collect();
        api.set_secrets(&acct, &clean_script, &pair_refs)
            .await
            .map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub async fn cf_remove<R: Runtime>(
        app: AppHandle<R>,
        state: State<'_, ShellState>,
        account_id: String,
        script_name: String,
    ) -> Result<bool, String> {
        let acct = cloudflare::validate_account_id(&account_id)
            .map_err(|e| e.to_string())?
            .to_owned();
        let clean_script =
            cloudflare::validate_script_name(&script_name).map_err(|e| e.to_string())?;
        let summary = json!({
            "action": "cf_remove",
            "accountId": acct,
            "scriptName": clean_script,
        });
        state
            .request_approval(&app, "Approve Worker Removal", &summary)
            .await?;

        let bearer = state.cf_bearer()?;
        let api = cloudflare::Api::new(&state.http, &bearer);
        api.remove_script(&acct, &clean_script)
            .await
            .map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub async fn gh_device_start(
        state: State<'_, ShellState>,
    ) -> Result<PublicDevicePrompt, String> {
        let client_id = state
            .config
            .gh_client_id
            .as_deref()
            .ok_or_else(|| String::from("GitHub App client ID is not configured"))?;
        state
            .gh_auth
            .start(&state.http, github::DEVICE_CODE_URL, client_id)
            .await
            .map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub async fn gh_device_poll(state: State<'_, ShellState>) -> Result<PollStatus, String> {
        let client_id = state
            .config
            .gh_client_id
            .as_deref()
            .ok_or_else(|| String::from("GitHub App client ID is not configured"))?;
        let status = state
            .gh_auth
            .poll(&state.http, github::ACCESS_TOKEN_URL, client_id)
            .await
            .map_err(|e| e.to_string())?;
        if matches!(status, PollStatus::Authorized) {
            state.persist_gh_token();
        }
        Ok(status)
    }

    #[tauri::command]
    pub fn gh_disconnect(state: State<'_, ShellState>) -> Result<(), String> {
        state.disconnect_gh()
    }

    #[tauri::command]
    pub async fn gh_orgs(state: State<'_, ShellState>) -> Result<Vec<github::OrgEntry>, String> {
        let bearer = state.gh_bearer()?;
        let api = github::Api::new(&state.http, &bearer);
        api.list_orgs().await.map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub async fn gh_create_repo<R: Runtime>(
        app: AppHandle<R>,
        state: State<'_, ShellState>,
        req: GhCreateRepoRequest,
    ) -> Result<GhCreateRepoResult, String> {
        let clean_name = github::validate_repo_name(&req.name).map_err(|e| e.to_string())?;
        let clean_owner = req
            .owner
            .as_deref()
            .map(github::validate_org_name)
            .transpose()
            .map_err(|e| e.to_string())?;
        let clean_branch = req
            .branch
            .as_deref()
            .map(github::validate_branch_name)
            .transpose()
            .map_err(|e| e.to_string())?;
        for file in &req.files {
            github::validate_seed_path(&file.path).map_err(|e| e.to_string())?;
        }
        let file_paths: Vec<&str> = req.files.iter().map(|f| f.path.as_str()).collect();
        let summary = json!({
            "action": "gh_create_repo",
            "owner": clean_owner,
            "repoName": clean_name,
            "branch": clean_branch,
            "private": true,
            "fileCount": req.files.len(),
            "filePaths": file_paths,
            "enableActionsPr": req.enable_actions_pr,
        });
        state
            .request_approval(&app, "Approve Private Repository Setup", &summary)
            .await?;

        let bearer = state.gh_bearer()?;
        let api = github::Api::new(&state.http, &bearer);
        let repo = api
            .ensure_private_repo(clean_owner.as_deref(), &clean_name, &req.description)
            .await
            .map_err(|e| e.to_string())?;

        let (owner_login, repo_slug) =
            github::validate_full_name(&repo.full_name).map_err(|e| e.to_string())?;

        let commit_sha = if req.files.is_empty() {
            None
        } else {
            let branch = clean_branch.as_deref().unwrap_or(&repo.default_branch);
            api.ensure_branch(&owner_login, &repo_slug, &repo.default_branch, branch)
                .await
                .map_err(|e| e.to_string())?;
            let msg = req
                .commit_message
                .as_deref()
                .unwrap_or("Seed repository files");
            let sha = api
                .seed_files_single_commit(&owner_login, &repo_slug, branch, msg, &req.files)
                .await
                .map_err(|e| e.to_string())?;
            Some(sha)
        };

        if req.enable_actions_pr {
            api.enable_actions_pr_creation(&owner_login, &repo_slug)
                .await
                .map_err(|e| e.to_string())?;
        }

        Ok(GhCreateRepoResult { repo, commit_sha })
    }

    pub(crate) fn cancel_oauth_slot(state: &ShellState, provider_id: &str, generation: u64) {
        let mut map = state
            .oauth_pending
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        if let Some(entry) = map.get_mut(provider_id)
            && entry.slot.is_current(generation)
        {
            entry.slot.cancel();
            entry.flow = None;
            entry.cancel_rx = None;
        }
    }

    #[tauri::command]
    pub async fn oauth_loopback_start<R: Runtime>(
        app: AppHandle<R>,
        state: State<'_, ShellState>,
        provider_id: String,
    ) -> Result<String, String> {
        if app.try_state::<Opener<R>>().is_none() {
            return Err(String::from(
                "tauri-plugin-opener must be registered on the host app",
            ));
        }
        let provider = state
            .config
            .oauth_providers
            .get(&provider_id)
            .cloned()
            .ok_or_else(|| format!("Unknown OAuth provider: {provider_id}"))?;

        let slot = {
            let mut map = state
                .oauth_pending
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let entry = map.entry(provider_id.clone()).or_default();
            let (generation, cancel_rx) = entry.slot.begin();
            entry.generation = generation;
            entry.flow = None;
            entry.cancel_rx = Some(cancel_rx);
            generation
        };

        let flow = match Flow::begin(provider, &state.config.app_name).await {
            Ok(flow) => flow,
            Err(err) => {
                cancel_oauth_slot(&state, &provider_id, slot);
                return Err(connect_err_msg(err));
            }
        };
        let auth_url = flow.url.clone();
        if let Err(err) = app.opener().open_url(&auth_url, None::<&str>) {
            cancel_oauth_slot(&state, &provider_id, slot);
            return Err(err.to_string());
        }

        let mut map = state
            .oauth_pending
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        let Some(entry) = map.get_mut(&provider_id) else {
            return Err(String::from("OAuth session missing"));
        };
        if !entry.slot.is_current(slot) {
            return Err(String::from("OAuth sign-in was superseded"));
        }
        entry.flow = Some(flow);
        Ok(auth_url)
    }

    #[tauri::command]
    pub async fn oauth_loopback_wait(
        state: State<'_, ShellState>,
        provider_id: String,
    ) -> Result<bool, String> {
        let (generation, flow, cancel_rx) = {
            let mut map = state
                .oauth_pending
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let Some(entry) = map.get_mut(&provider_id) else {
                return Err(format!("No pending sign-in for provider {provider_id}"));
            };
            let generation = entry.generation;
            let flow = entry
                .flow
                .take()
                .ok_or_else(|| format!("Call oauth_loopback_start first for {provider_id}"))?;
            let cancel_rx = entry
                .cancel_rx
                .take()
                .ok_or_else(|| format!("Missing cancellation handle for {provider_id}"))?;
            (generation, flow, cancel_rx)
        };

        let token = flow
            .finish(&state.http, OAUTH_WAIT_TIMEOUT, cancel_rx)
            .await
            .map_err(connect_err_msg)?;
        let mut tokens = state.oauth_tokens.lock().unwrap_or_else(|e| e.into_inner());
        let current = {
            let map = state
                .oauth_pending
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            map.get(&provider_id)
                .is_some_and(|e| e.slot.is_current(generation))
        };
        if !current {
            return Err(String::from("OAuth sign-in was cancelled"));
        }
        tokens.insert(provider_id, token);
        Ok(true)
    }

    #[tauri::command]
    pub async fn http_request(
        state: State<'_, ShellState>,
        req: HttpBridgeRequest,
    ) -> Result<HttpBridgeResponse, String> {
        net::http_request_allowed(
            &state.http_allowlist,
            &req,
            &state.config.user_agent,
            net::DEFAULT_MAX_BYTES,
        )
        .await
        .map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub async fn fetch_public_https(
        state: State<'_, ShellState>,
        url: String,
        max_bytes: Option<usize>,
    ) -> Result<AuditFetchResult, String> {
        let parsed = net::validate_public_https_url(&url).map_err(|e| e.to_string())?;
        net::fetch_verified_https(
            parsed,
            &state.config.user_agent,
            max_bytes.unwrap_or(net::DEFAULT_MAX_BYTES),
        )
        .await
        .map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub async fn save_download<R: Runtime>(
        app: AppHandle<R>,
        state: State<'_, ShellState>,
        name: String,
        bytes: Vec<u8>,
    ) -> Result<String, String> {
        if app.try_state::<Dialog<R>>().is_none() {
            return Err(String::from(
                "tauri-plugin-dialog must be registered on the host app",
            ));
        }
        let ext_refs: Vec<&str> = state
            .config
            .allowed_save_extensions
            .iter()
            .map(String::as_str)
            .collect();
        let safe_name = files::validate_save_name(&name, &ext_refs).map_err(|e| e.to_string())?;
        let ext = safe_name.rsplit('.').next().unwrap_or("json").to_owned();
        let filter_label = state.config.app_name.clone();
        let app_clone = app.clone();

        let picked = tokio::task::spawn_blocking(move || {
            app_clone
                .dialog()
                .file()
                .set_file_name(&safe_name)
                .add_filter(&filter_label, &[ext.as_str()])
                .blocking_save_file()
        })
        .await
        .map_err(|e| e.to_string())?;

        let Some(file_path) = picked else {
            return Err(String::from("Save cancelled"));
        };
        let path_buf = file_path.into_path().map_err(|e| e.to_string())?;
        files::write_atomic(&path_buf, &bytes).map_err(|e| e.to_string())?;
        Ok(path_buf.display().to_string())
    }

    #[tauri::command]
    pub fn state_load<R: Runtime>(
        app: AppHandle<R>,
        state: State<'_, ShellState>,
    ) -> Result<Option<String>, String> {
        let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let store = StateStore::new(dir.join(&state.config.state_filename));
        store.load().map_err(|e| e.to_string())
    }

    #[tauri::command]
    pub fn state_save<R: Runtime>(
        app: AppHandle<R>,
        state: State<'_, ShellState>,
        state_json: String,
    ) -> Result<(), String> {
        let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
        let store = StateStore::new(dir.join(&state.config.state_filename));
        store.save(&state_json).map_err(|e| e.to_string())
    }
}

/// Runs the Legallas Linux desktop Tauri 2 application.
#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let config = ShellConfig::legallas_default();
    let shell_state = ShellState::new(config).expect("valid Legallas desktop shell configuration");

    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(shell_state)
        .on_window_event(|window, event| {
            let label = window.label();
            if is_approval_window_label(label)
                && matches!(
                    event,
                    WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed
                )
            {
                window
                    .app_handle()
                    .state::<ShellState>()
                    .approval
                    .cancel(label);
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::secret_has,
            commands::secret_set,
            commands::secret_delete,
            commands::secret_clear_all,
            commands::secret_get,
            commands::approve_ready,
            commands::approve_answer,
            commands::cf_connect,
            commands::cf_disconnect,
            commands::cf_accounts,
            commands::cf_deploy,
            commands::cf_set_secrets,
            commands::cf_remove,
            commands::gh_device_start,
            commands::gh_device_poll,
            commands::gh_disconnect,
            commands::gh_orgs,
            commands::gh_create_repo,
            commands::oauth_loopback_start,
            commands::oauth_loopback_wait,
            commands::http_request,
            commands::fetch_public_https,
            commands::save_download,
            commands::state_load,
            commands::state_save,
        ])
        .build(tauri::generate_context!())
        .expect("error while building Legallas desktop application")
        .run(|app, event| {
            if let RunEvent::WindowEvent { label, event, .. } = event
                && is_approval_window_label(&label)
                && matches!(
                    event,
                    WindowEvent::CloseRequested { .. } | WindowEvent::Destroyed
                )
            {
                app.state::<ShellState>().approval.cancel(&label);
            }
        });
}

#[cfg(test)]
mod tests {
    use std::fs;
    use std::future::Future;

    use character_kit_core::secrets::MemoryStore;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    use super::*;

    fn run_async<F: Future>(future: F) -> F::Output {
        tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .unwrap()
            .block_on(future)
    }

    async fn spawn_mock_http_once(status_line: &str, content_type: &str, body: &str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let resp = format!(
            "HTTP/1.1 {status_line}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        tokio::spawn(async move {
            if let Ok((mut sock, _)) = listener.accept().await {
                let mut buf = [0u8; 4096];
                let _ = sock.read(&mut buf).await;
                let _ = sock.write_all(resp.as_bytes()).await;
            }
        });
        format!("http://127.0.0.1:{}", addr.port())
    }

    #[test]
    fn config_validation_enforces_subset_reserved_keys_and_approval_labels() {
        let cfg = ShellConfig::legallas_default();
        cfg.validate().unwrap();
        assert_eq!(cfg.service_id, "org.coloradostartups.legallas");

        let mut bad_subset = cfg.clone();
        bad_subset.readable_secrets = vec![String::from("unlisted-key")];
        assert!(bad_subset.validate().is_err());

        let mut reserved = cfg.clone();
        reserved
            .writable_secrets
            .push(String::from("__character_kit_cf_token"));
        assert!(reserved.validate().is_err());

        let mut bad_approval_path = cfg.clone();
        bad_approval_path.approval_path = String::from("../approve.html");
        assert!(bad_approval_path.validate().is_err());

        assert!(is_approval_window_label("approve-1"));
        assert!(!is_approval_window_label("main"));
        assert!(!is_approval_window_label("approve-"));
    }

    #[test]
    fn allowlist_store_and_provider_tokens_isolate_secrets_across_restarts() {
        let store = Arc::new(MemoryStore::new());
        let cfg = ShellConfig::legallas_default();
        let state = ShellState::with_shared_store(cfg.clone(), store.clone()).unwrap();

        state
            .secrets
            .set(&cfg.service_id, "legallas-control-prefix", "matter-2026")
            .unwrap();
        assert!(
            state
                .secrets
                .has(&cfg.service_id, "legallas-control-prefix")
                .unwrap()
        );
        assert_eq!(
            state
                .secrets
                .get(&cfg.service_id, "legallas-control-prefix")
                .unwrap()
                .as_deref(),
            Some("matter-2026")
        );
        assert!(matches!(
            state
                .secrets
                .get(&cfg.service_id, "__character_kit_cf_token"),
            Err(SecretError::UnknownKey(_))
        ));

        let cf_tok = Token::with_refresh(
            String::from("cf-mock-bearer"),
            Some(String::from("cf-ref")),
            900,
        );
        state.persist_cf_token(&cf_tok);
        let gh_tok = Token::with_refresh(String::from("gh-mock-bearer"), None, 900);
        state.gh_auth.restore_token(gh_tok);
        state.persist_gh_token();

        let restarted = ShellState::with_shared_store(cfg.clone(), store.clone()).unwrap();
        assert_eq!(restarted.cf_bearer().unwrap(), "cf-mock-bearer");
        assert_eq!(restarted.gh_bearer().unwrap(), "gh-mock-bearer");

        restarted.clear_cf_token().unwrap();
        restarted.disconnect_gh().unwrap();
        let after_disconnect = ShellState::with_shared_store(cfg.clone(), store.clone()).unwrap();
        assert!(after_disconnect.cf_bearer().is_err());
        assert!(after_disconnect.gh_bearer().is_err());

        store
            .set(
                &cfg.service_id,
                "__character_kit_cf_token",
                r#"{"secret":"expired","refresh_secret":null,"expires_at_unix":1}"#,
            )
            .unwrap();
        let after_expired = ShellState::with_shared_store(cfg.clone(), store.clone()).unwrap();
        assert!(after_expired.cf_bearer().is_err());
        assert_eq!(
            store
                .get(&cfg.service_id, "__character_kit_cf_token")
                .unwrap(),
            None
        );
    }

    struct FailingDeleteStore {
        inner: MemoryStore,
    }

    impl SecretStore for FailingDeleteStore {
        fn get(&self, service: &str, key: &str) -> Result<Option<String>, SecretError> {
            self.inner.get(service, key)
        }
        fn has(&self, service: &str, key: &str) -> Result<bool, SecretError> {
            self.inner.has(service, key)
        }
        fn set(&self, service: &str, key: &str, value: &str) -> Result<(), SecretError> {
            self.inner.set(service, key, value)
        }
        fn delete(&self, _service: &str, _key: &str) -> Result<(), SecretError> {
            Err(SecretError::Backend(String::from("keyring locked")))
        }
    }

    #[test]
    fn disconnect_propagates_keyring_delete_errors() {
        let store = Arc::new(FailingDeleteStore {
            inner: MemoryStore::new(),
        });
        let state = ShellState::with_shared_store(ShellConfig::legallas_default(), store).unwrap();
        state
            .gh_auth
            .restore_token(Token::with_refresh(String::from("gh-tok"), None, 900));
        state.persist_gh_token();
        assert!(
            state
                .disconnect_gh()
                .unwrap_err()
                .contains("keyring locked")
        );
    }

    #[test]
    fn approval_gate_verifies_digests_and_cancels_cleanly() {
        run_async(async {
            let state = ShellState::with_shared_store(
                ShellConfig::legallas_default(),
                Arc::new(MemoryStore::new()),
            )
            .unwrap();
            let ticket = state
                .approval
                .open(String::from(r#"{"action":"cf_remove"}"#));
            let view = state.approval.view(&ticket.label).unwrap();
            assert!(
                !state
                    .approval
                    .answer_with_digest(&ticket.label, true, "deadbeef")
            );
            assert!(
                state
                    .approval
                    .answer_with_digest(&ticket.label, true, &view.digest)
            );
            assert!(ticket.receiver.await.unwrap());

            let ticket2 = state
                .approval
                .open(String::from(r#"{"action":"gh_create_repo"}"#));
            state.approval.cancel(&ticket2.label);
            assert!(!ticket2.receiver.await.unwrap());
        });
    }

    #[test]
    fn files_and_state_store_write_atomically_with_strict_validation() {
        let cfg = ShellConfig::legallas_default();
        let ext_refs: Vec<&str> = cfg
            .allowed_save_extensions
            .iter()
            .map(String::as_str)
            .collect();
        assert_eq!(
            files::validate_save_name("legallas-export.json", &ext_refs).unwrap(),
            "legallas-export.json"
        );
        assert!(files::validate_save_name("../escape.json", &ext_refs).is_err());
        assert!(files::validate_save_name("script.sh", &ext_refs).is_err());

        let tmp =
            std::env::temp_dir().join(format!("legallas-desktop-test-{}", std::process::id()));
        let state_file = tmp.join(&cfg.state_filename);
        let store = StateStore::new(state_file.clone());
        store.save(r#"{"step":"ready"}"#).unwrap();
        assert_eq!(
            store.load().unwrap().as_deref(),
            Some(r#"{"step":"ready"}"#)
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = fs::metadata(&state_file).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        fs::remove_dir_all(&tmp).unwrap();
    }

    #[test]
    fn mock_oauth_cloudflare_github_and_net_allowlist_delegate_to_core() {
        run_async(async {
            let http = reqwest::Client::new();

            // Mock OAuth PKCE loopback exchange
            let token_url = spawn_mock_http_once(
                "200 OK",
                "application/json",
                r#"{"access_token":"oauth-tok","token_type":"bearer","expires_in":900}"#,
            )
            .await;
            let provider = Provider {
                name: String::from("MockCF"),
                authorize_url: String::from("https://example.test/auth"),
                token_url,
                revoke_url: None,
                client_id: String::from("client-123"),
                scope: String::from("workers-scripts.admin"),
                denied_codes: vec![String::from("access_denied")],
                default_expires_in: 900,
            };
            let flow = Flow::begin(provider, "Legallas").await.unwrap();
            let parsed = reqwest::Url::parse(&flow.url).unwrap();
            let redirect_uri = parsed
                .query_pairs()
                .find(|(k, _)| k == "redirect_uri")
                .map(|(_, v)| v.into_owned())
                .unwrap();
            let state_param = parsed
                .query_pairs()
                .find(|(k, _)| k == "state")
                .map(|(_, v)| v.into_owned())
                .unwrap();
            let callback_client = reqwest::Client::new();
            let cb_url = format!("{redirect_uri}?code=auth-code-1&state={state_param}");
            let (_tx, rx) = tokio::sync::oneshot::channel();
            let (cb_res, tok_res) = tokio::join!(
                callback_client.get(&cb_url).send(),
                flow.finish(&http, Duration::from_secs(5), rx)
            );
            assert_eq!(cb_res.unwrap().status(), 200);
            assert_eq!(tok_res.unwrap().bearer(), Some("oauth-tok"));

            // Mock Cloudflare accounts call
            let cf_base = spawn_mock_http_once(
                "200 OK",
                "application/json",
                r#"{"success":true,"errors":[],"result":[{"id":"0123456789abcdef0123456789abcdef","name":"Founder Acct"}]}"#,
            )
            .await;
            let cf_api = cloudflare::Api::with_base(&http, &cf_base, "oauth-tok");
            let accts = cf_api.accounts().await.unwrap();
            assert_eq!(accts.len(), 1);
            assert_eq!(accts[0].name, "Founder Acct");

            // Mock GitHub device flow start + poll + org list
            let gh_code_url = spawn_mock_http_once(
                "200 OK",
                "application/json",
                r#"{"device_code":"dev-1","user_code":"ABCD-EFGH","verification_uri":"https://github.com/login/device","expires_in":900,"interval":1}"#,
            )
            .await;
            let gh_auth = GitHubAuth::new();
            let prompt = gh_auth
                .start(&http, &gh_code_url, "gh-client-1")
                .await
                .unwrap();
            assert_eq!(prompt.user_code, "ABCD-EFGH");

            let gh_token_url = spawn_mock_http_once(
                "200 OK",
                "application/json",
                r#"{"access_token":"ghu_mock_1","token_type":"bearer","expires_in":3600}"#,
            )
            .await;
            let poll = gh_auth
                .poll(&http, &gh_token_url, "gh-client-1")
                .await
                .unwrap();
            assert_eq!(poll, PollStatus::Authorized);
            let gh_bearer = gh_auth.bearer().unwrap();
            assert_eq!(gh_bearer, "ghu_mock_1");

            let gh_api_base = spawn_mock_http_once(
                "200 OK",
                "application/json",
                r#"{"installations":[{"account":{"login":"Colorado-Startups","type":"Organization"}}]}"#,
            )
            .await;
            let gh_api = github::Api::with_base(&http, &gh_api_base, &gh_bearer);
            let orgs = gh_api.list_orgs().await.unwrap();
            assert_eq!(orgs[0].login, "Colorado-Startups");

            // Net allowlist & SSRF checks
            let allowlist = HostAllowlist::new(["api.cloudflare.com", "api.github.com"]);
            let disallowed = HttpBridgeRequest {
                method: String::from("GET"),
                url: String::from("https://evil.example.com/steal"),
                headers: Vec::new(),
                body: None,
            };
            assert!(
                net::http_request_allowed(&allowlist, &disallowed, "legallas-desktop/0.1", 1024)
                    .await
                    .is_err()
            );
            assert!(net::validate_public_https_url("http://127.0.0.1:8080/").is_err());
        });
    }

    #[test]
    fn oauth_slot_cancel_clears_only_current_generation() {
        let state = ShellState::with_shared_store(
            ShellConfig::legallas_default(),
            Arc::new(MemoryStore::new()),
        )
        .unwrap();
        let first_gen = {
            let mut map = state.oauth_pending.lock().unwrap();
            let entry = map.entry(String::from("demo")).or_default();
            let (generation, cancel_rx) = entry.slot.begin();
            entry.generation = generation;
            entry.cancel_rx = Some(cancel_rx);
            generation
        };
        commands::cancel_oauth_slot(&state, "demo", first_gen);
        {
            let map = state.oauth_pending.lock().unwrap();
            let entry = map.get("demo").unwrap();
            assert!(!entry.slot.is_current(first_gen));
            assert!(entry.cancel_rx.is_none());
            assert!(entry.flow.is_none());
        }

        let second_gen = {
            let mut map = state.oauth_pending.lock().unwrap();
            let entry = map.entry(String::from("demo")).or_default();
            let (generation, cancel_rx) = entry.slot.begin();
            entry.generation = generation;
            entry.cancel_rx = Some(cancel_rx);
            generation
        };
        // Stale error path from first_gen must not clear the newer second_gen slot.
        commands::cancel_oauth_slot(&state, "demo", first_gen);
        {
            let map = state.oauth_pending.lock().unwrap();
            let entry = map.get("demo").unwrap();
            assert!(entry.slot.is_current(second_gen));
            assert!(entry.cancel_rx.is_some());
        }
    }
}
