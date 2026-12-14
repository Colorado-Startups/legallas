# Legallas Linux Desktop Shell

Free, open-source Linux desktop shell for [Legallas](../README.md) (`Apache-2.0`), built with Tauri 2 and [`character-kit-core`](https://github.com/Colorado-Startups/character-kit) (`v1.1.1`).

Legallas is not a lawyer or law firm. Have your own lawyer review before you sign, file, or rely on anything.

## Security Boundaries

- **Keychain custody**: User-configurable allowlisted secrets (`legallas-room-secret`, `legallas-mcp-token`, `legallas-control-prefix`) are stored in the OS Secret Service keyring via `character_kit_core::secrets::AllowlistStore`. Only `legallas-control-prefix` is readable back to the webview.
- **Native token isolation**: Cloudflare OAuth tokens and GitHub App device-flow tokens stay in native Rust memory and `__character_kit_*` keychain slots, never exposed over IPC.
- **Per-command capabilities**: `src-tauri/build.rs` generates per-command permissions via `tauri_build::AppManifest::new().commands(...)`. The `main` window capability (`capabilities/default.json`) excludes `approve_ready` and `approve_answer`, while `approve-*` confirmation windows (`capabilities/approve.json`) receive only `approve_ready` and `approve_answer`.
- **Atomic writes**: Local state and user-saved exports validate filenames and write atomically with `0600` Unix permissions using `character_kit_core::files::{validate_save_name, write_atomic}`.

## Local Verification

```bash
cargo +1.94.0 test --locked --manifest-path desktop-linux/src-tauri/Cargo.toml
```

## Linux Packaging

Tagged releases (`v*`) and `workflow_dispatch` runs build `.deb` and `.AppImage` packages for `x64` and `arm64` via `.github/workflows/linux-release.yml` and `Colorado-Startups/character-kit/.github/workflows/linux-build.yml`.
