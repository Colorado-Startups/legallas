# Access management

Part of the [security policies](README.md). Version 1.1, 2026-11-17.

## Purpose

Only people the room owner invited, one by one, reach a room. Each sees only what their role allows. Removing a person
ends every way they had in.

## Two locks on every request

```mermaid
flowchart LR
  P[Person or AI app] --> A["Lock 1: Cloudflare Access proves the email"]
  A --> M["Lock 2: the members table decides what that email may see"]
  M --> R[Room, files, MCP tools]
```

| Rule | Kind | Evidence |
|---|---|---|
| The Worker verifies the signed Access token on every request, static files included: issuer, audience, RS256, expiry, email | Built in | `web/worker/auth.ts` |
| No Access team or audience configured: every request is refused | Built in | `web/worker/auth.ts` |
| No members row: no entry | Built in | `web/worker/auth.ts` |
| The development identity works only on localhost, and a test bans it from production config | Built in | `web/worker/auth.ts`, `web/worker/config.test.ts` |
| Writes check the exact Origin and `Sec-Fetch-Site` | Built in | `web/worker/http.ts` |
| No `workers.dev` or preview URL: the custom domain behind Access is the only way in | Built in | `web/wrangler.example.jsonc` |

## Sign-in

| Rule | Kind | Evidence |
|---|---|---|
| Access lists each person's email. Never a whole domain | Room owner | `web/connect/security-brief.md` |
| Members sign in with a one-time email code. The room owner uses the Cloudflare login with its own multi-factor sign-in | Room owner | `docs/design/rooms-and-grants.md`, "Sign-in, and keeping Access in step without a token" |
| `REQUIRE_MFA` = `"1"`: the room and the AI sign-in refuse any Access session whose token (`amr`) shows no security key, TOTP authenticator (`otp`), or biometric. Bare `mfa` and email-only claims never count; a missing claim fails closed | Built in; the room owner turns it on | `web/worker/mfa.ts`, `web/worker/room.ts`, `web/mcp/authorize.ts` |
| Access prompts for that key or biometric (independent MFA) on top of the code, at no cost on Zero Trust Free | Room owner, recommended | `docs/design/rooms-and-grants.md` |
| Sign-ins limited to the room owner's chosen countries | Room owner | An Access policy rule |
| Session length is set on the Access application. The Worker enforces the token's expiry | Room owner | `docs/design/rooms-and-grants.md` |
| The room owner gets an email on every new session by another member | Built in | `web/worker/signins.ts` |

## Roles

| Role | Sees | Can do |
|---|---|---|
| Owner | Everything, privileged included | Everything counsel can, plus the activity log and admin pages |
| Counsel | Everything, privileged included | View, download, upload, comment, Ask, connect their own AI, approve their own AI's drafts |
| Guest (deal and matter rooms, off unless `ROOMS_ENABLED`) | That room's folders. Investors never see privileged; matter-room counsel do | Only that room's guest routes. Never a member route or the MCP server |

Evidence: `web/worker/auth.ts`, `web/worker/rooms.ts`, `web/worker/privilege.ts`. A path with "privileged" in any segment
is hidden from a role without access, and answers like a missing document.

## AI connections (MCP)

| Rule | Kind | Evidence |
|---|---|---|
| OAuth 2.1 with PKCE, one scope, `case.read`. Tokens bound to this server | Built in | `web/mcp/contract.ts`, `web/mcp/oauth.ts` |
| Access tokens last 1 hour. Refresh tokens rotate and end 30 days after sign-in | Built in | `web/mcp/contract.ts` |
| A consent page names the app before access is granted | Built in | `web/mcp/authorize.ts` |
| Every tool call re-reads the member's row and role | Built in | `web/mcp/server.ts` |
| Self-registration accepts only allowlisted callbacks, caps metadata at 4 KB, and expires unused registrations after 30 days | Built in | `web/mcp/oauth.ts`, `web/mcp/contract.ts` |
| Members see and revoke their own connections; the room owner can revoke anyone's | Built in | `web/mcp/connections.ts` |
| A daily sweep revokes grants whose member is gone | Built in | `web/mcp/sweep.ts` |

## Joining and leaving

| Step | Kind | Evidence |
|---|---|---|
| Add a member: the room owner's command line writes `members` and logs `person_added` | Room owner | `web/scripts/member.ts` |
| Every add, role change, removal, and session revocation writes an `access_events` row: who ran it, the action, the email. Append-only by trigger | Built in | `web/scripts/member.ts`, `web/migrations/0012_deal_rooms.sql` |
| Remove a member (4-step order): (1) delete `members` and revoke `room_members`; (2) delete `member_sessions`, `member_auth_tokens`, `member_webauthn_challenges`; (3) delete `member_oauth_identities`; (4) record `sessions_ended` (`pq_d1_revoked`) and print MCP grant cleanup (`/connections`, daily sweep) | Built in (no Access API token needed) | `web/scripts/member.ts`, `web/mcp/server.ts`, `web/mcp/sweep.ts` |
| Quarterly access review: every member, AI connection and guest invitation, with last use; flags anything unused in 90 days | Room owner runs `npm run access-review` | `web/scripts/access-review.ts`, `web/README.md` |
| Guest invitations expire: 120 days by default, 730 at most | Built in | `web/scripts/room.ts` |
| Admin pages (`/admin/clients`) are owner-only | Built in | `web/mcp/admin-clients.ts` |

## Who administers the room

| Rule | Kind |
|---|---|
| The room owner's Cloudflare account has multi-factor sign-in on every member | Room owner |
| Cloudflare's account-wide "enforce two-factor" setting is on when the account has more than one member | Room owner |
| Worker secrets and the deploy token live in Cloudflare and the room's GitHub environment, never in a repository | Room owner |
| Colorado Startups holds no access to any room or room account | Built in by design ([`SECURITY.md`](../../SECURITY.md)) |

## Auth setup matrix (self-hosted PQ Auth)

| Method | Enrollment / Route | Secrets / Vars | Storage | Satisfies `REQUIRE_MFA="1"` |
| --- | --- | --- | --- | --- |
| Passkeys (WebAuthn FIDO2) | `/security/` -> `/api/auth/passkey/*` | `webcrypto_modern_algorithms` flag | `member_passkeys`, `member_webauthn_challenges` | Yes (per-session proof) |
| Encrypted TOTP + recovery codes | `/security/` -> `/api/auth/totp/*` | `PQ_KEM_PRIVATE_SEED_V1` (`ML-KEM-768`) | `member_totp_factors`, `member_recovery_codes` | Yes (per-session proof) |
| Google OAuth / OIDC | `/api/auth/oauth/google/start` & `/callback` | `GOOGLE_OAUTH_CLIENT_ID`, `GOOGLE_OAUTH_CLIENT_SECRET`, `OAUTH_STATE_SECRET` | `member_oauth_identities` | Step-up required when `REQUIRE_MFA="1"` |
| Apple Sign In (OIDC `form_post`) | `/api/auth/oauth/apple/start` & `POST /callback` | `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY`, `OAUTH_STATE_SECRET` | `member_oauth_identities` | Step-up required when `REQUIRE_MFA="1"` |
| Microsoft OAuth / OIDC | `/api/auth/oauth/microsoft/start` & `/callback` | `MICROSOFT_OAUTH_CLIENT_ID`, `MICROSOFT_OAUTH_CLIENT_SECRET`, `OAUTH_STATE_SECRET` | `member_oauth_identities` | Step-up required when `REQUIRE_MFA="1"` |
| GitHub OAuth | `/api/auth/oauth/github/start` & `/callback` | `GITHUB_OAUTH_CLIENT_ID`, `GITHUB_OAUTH_CLIENT_SECRET`, `OAUTH_STATE_SECRET` | `member_oauth_identities` | Step-up required when `REQUIRE_MFA="1"` |
| LinkedIn OAuth / OIDC | `/api/auth/oauth/linkedin/start` & `/callback` | `LINKEDIN_OAUTH_CLIENT_ID`, `LINKEDIN_OAUTH_CLIENT_SECRET`, `OAUTH_STATE_SECRET` | `member_oauth_identities` | Step-up required when `REQUIRE_MFA="1"` |

All OAuth callbacks require a verified email matching `members` or an active `room_members` row (invite-only; `/api/auth/join` is never mounted).

## Explicit 4-step revocation order

```mermaid
flowchart LR
  S1["1. members + room_members<br/>immediate gate denial"] --> S2["2. member_sessions, auth_tokens,<br/>webauthn_challenges purged"] --> S3["3. member_oauth_identities<br/>unlinked"] --> S4["4. MCP OAUTH_KV grants<br/>+ handoff JTIs expired/cleared"]
```

## Verification status (Passkey and Apple/Google OIDC)

| Check | Scope | Status |
| --- | --- | --- |
| Automated route & D1 proof | Passkey register/auth, Google & Apple OIDC callback, invite-only gate, and `member remove` 4-step D1 revocation (`web/worker/routes/pq-auth.test.ts`, `web/scripts/member.test.ts`) | Verified in CI |
| Live third-party tenant proof | Deployed room with real Apple Developer / Google Cloud OAuth credentials and hardware/platform passkey | Operator runbook step per deployed room |

## Gaps

| Gap | What it would take |
|---|---|
| Members sign in with magic link or OAuth alone until the room owner sets `REQUIRE_MFA="1"` | Set `REQUIRE_MFA="1"` in `wrangler.jsonc` and `wrangler.mcp.jsonc`; each person enrolls a passkey or TOTP authenticator at `/security/` |
| Existing MCP `OAUTH_KV` grants persist until revoked on `/connections` or cleared by the daily sweep | Next MCP tool call already fails immediately because `members` is re-read on every call |

## Review

Every 12 months, and when a role, a sign-in method or an MCP tool changes.
