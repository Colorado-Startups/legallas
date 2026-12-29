// SPDX-License-Identifier: Apache-2.0
// Client script for /security/ (Passkeys, ML-KEM-768 TOTP + recovery codes, optional OIDC).
// Keeps any ML-DSA-65 X-CS-Step-Up proof strictly in memory (never localStorage/sessionStorage).

const COSE_LABELS = {
  '-49': 'ML-DSA-65 (PQ)',
  '-48': 'ML-DSA-44 (PQ)',
  '-50': 'ML-DSA-87 (PQ)',
  '-8': 'EdDSA',
  '-7': 'ES256',
  '-257': 'RS256',
};

const PROVIDER_LABELS = {
  google: 'Google',
  microsoft: 'Microsoft',
  apple: 'Apple',
  github: 'GitHub',
  linkedin: 'LinkedIn',
  gitlab: 'GitLab',
  slack: 'Slack',
  discord: 'Discord',
  huggingface: 'Hugging Face',
  orcid: 'ORCID',
};

let stepUpToken = null;
let totpUseRecovery = false;
let latestCodes = [];
let latestSecret = '';

function bytesToBase64Url(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(input) {
  const padded = input.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(input.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const msgEl = document.querySelector('[data-sec-message]');
const backLink = document.querySelector('[data-back-link]');
const emailEl = document.querySelector('[data-sec-email]');
const roleEl = document.querySelector('[data-sec-role]');
const mfaBadge = document.querySelector('[data-sec-mfa-badge]');
const tlsBadge = document.querySelector('[data-sec-tls-badge]');
const passkeyVerifyBtn = document.querySelector('[data-passkey-verify]');
const passkeyList = document.querySelector('[data-passkey-list]');
const passkeyAddForm = document.querySelector('[data-passkey-add-form]');
const passkeyAddBtn = document.querySelector('[data-passkey-add-btn]');
const totpState = document.querySelector('[data-totp-state]');
const totpUnavailable = document.querySelector('[data-totp-unavailable]');
const totpStart = document.querySelector('[data-totp-start]');
const totpEnrollBtn = document.querySelector('[data-totp-enroll-btn]');
const totpSetup = document.querySelector('[data-totp-setup]');
const totpSecretEl = document.querySelector('[data-totp-secret]');
const totpUriEl = document.querySelector('[data-totp-uri]');
const copySecretBtn = document.querySelector('[data-copy-secret]');
const totpConfirmForm = document.querySelector('[data-totp-confirm-form]');
const totpConfirmBtn = document.querySelector('[data-totp-confirm-btn]');
const recoveryDisplay = document.querySelector('[data-recovery-display]');
const recoveryList = document.querySelector('[data-recovery-list]');
const copyCodesBtn = document.querySelector('[data-copy-codes]');
const totpManage = document.querySelector('[data-totp-manage]');
const recoveryRemaining = document.querySelector('[data-recovery-remaining]');
const totpVerifyForm = document.querySelector('[data-totp-verify-form]');
const totpVerifyLabel = document.querySelector('[data-totp-verify-label]');
const totpVerifyInput = document.querySelector('#totp-verify-code');
const totpVerifyBtn = document.querySelector('[data-totp-verify-btn]');
const totpToggleRecoveryBtn = document.querySelector('[data-totp-toggle-recovery]');
const rotateCodesBtn = document.querySelector('[data-rotate-codes]');
const disableTotpBtn = document.querySelector('[data-disable-totp]');
const oidcCard = document.querySelector('[data-oidc-card]');
const oidcIdentities = document.querySelector('[data-oidc-identities]');
const oidcLinkButtons = document.querySelector('[data-oidc-link-buttons]');

function showMessage(text, tone = 'info') {
  if (!msgEl) return;
  msgEl.textContent = text;
  msgEl.dataset.tone = tone;
  msgEl.hidden = false;
}

function authHeaders(includeJson = true) {
  const headers = {};
  if (includeJson) headers['Content-Type'] = 'application/json';
  if (stepUpToken) headers['X-CS-Step-Up'] = stepUpToken;
  return headers;
}

function formatDate(iso) {
  if (!iso) return 'never';
  return String(iso).slice(0, 10);
}

function renderPasskeys(passkeys) {
  if (!passkeyList) return;
  passkeyList.replaceChildren();
  if (!Array.isArray(passkeys) || passkeys.length === 0) {
    const empty = document.createElement('li');
    empty.className = 'sec-empty';
    empty.textContent = 'No passkeys enrolled yet.';
    passkeyList.appendChild(empty);
    return;
  }
  for (const key of passkeys) {
    const li = document.createElement('li');
    li.className = 'sec-item';
    const meta = document.createElement('div');
    meta.className = 'sec-item-meta';
    const title = document.createElement('span');
    title.className = 'sec-item-title';
    title.textContent = key.nickname || 'Passkey';
    const algLabel = COSE_LABELS[String(key.cose_alg)] ?? `COSE ${key.cose_alg}`;
    const detail = document.createElement('span');
    detail.className = 'auth-hint';
    detail.textContent = `${algLabel} | Added ${formatDate(key.created_at)} | Last used ${formatDate(key.last_used_at)}`;
    meta.append(title, detail);

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'door-button auth-button-danger sec-small-btn';
    removeBtn.textContent = 'Remove';
    removeBtn.addEventListener('click', () => { void deletePasskey(key.credential_id); });
    li.append(meta, removeBtn);
    passkeyList.appendChild(li);
  }
}

async function deletePasskey(credentialId) {
  const res = await fetch(`/api/auth/passkey/${encodeURIComponent(credentialId)}`, {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: authHeaders(false),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = data.error === 'step_up_required'
      ? 'Verify a passkey or authenticator code first to remove this passkey.'
      : data.error === 'last_login_method'
        ? 'Cannot remove your last active sign-in method.'
        : 'Could not remove passkey.';
    showMessage(err, 'error');
    return;
  }
  showMessage('Passkey removed.', 'success');
  await loadAll();
}

async function verifyPasskeyForSession() {
  if (!window.PublicKeyCredential || !navigator.credentials) {
    showMessage('Passkeys are not supported in this browser.', 'error');
    return;
  }
  const optRes = await fetch('/api/auth/passkey/authenticate/options', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: '{}',
  });
  const optData = await optRes.json().catch(() => ({}));
  if (!optRes.ok || !optData.options) {
    showMessage('Could not start passkey verification.', 'error');
    return;
  }
  const opts = optData.options;
  const assertion = await navigator.credentials.get({
    publicKey: {
      ...opts,
      challenge: base64UrlToBytes(opts.challenge),
      allowCredentials: Array.isArray(opts.allowCredentials)
        ? opts.allowCredentials.map((c) => ({ ...c, id: base64UrlToBytes(c.id) }))
        : undefined,
    },
  });
  if (!assertion || !(assertion instanceof PublicKeyCredential)) return;
  const response = assertion.response;
  const verifyRes = await fetch('/api/auth/passkey/authenticate/verify', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      challenge: opts.challenge,
      verify_current_session: true,
      response: {
        id: assertion.id,
        rawId: bytesToBase64Url(assertion.rawId),
        type: assertion.type,
        response: {
          clientDataJSON: bytesToBase64Url(response.clientDataJSON),
          authenticatorData: bytesToBase64Url(response.authenticatorData),
          signature: bytesToBase64Url(response.signature),
          userHandle: response.userHandle ? bytesToBase64Url(response.userHandle) : null,
        },
      },
    }),
  });
  const verifyData = await verifyRes.json().catch(() => ({}));
  if (!verifyRes.ok) {
    showMessage(
      verifyData.error === 'account_mismatch'
        ? 'That passkey belongs to a different account. Sign in with the matching passkey.'
        : 'Passkey verification failed.',
      'error',
    );
    return;
  }
  if (verifyData.step_up_token) stepUpToken = verifyData.step_up_token;
  showMessage('Session verified with passkey.', 'success');
  await loadAll();
}

function showRecoveryCodes(codes) {
  if (!recoveryDisplay || !recoveryList) return;
  latestCodes = codes;
  recoveryList.replaceChildren();
  for (const code of codes) {
    const li = document.createElement('li');
    li.textContent = code;
    recoveryList.appendChild(li);
  }
  recoveryDisplay.hidden = false;
}

function renderOidc(providers, identities) {
  if (!oidcCard || !oidcIdentities || !oidcLinkButtons) return;
  const hasProviders = Array.isArray(providers) && providers.length > 0;
  const hasIdentities = Array.isArray(identities) && identities.length > 0;
  if (!hasProviders && !hasIdentities) {
    oidcCard.hidden = true;
    return;
  }
  oidcIdentities.replaceChildren();
  if (!hasIdentities) {
    const empty = document.createElement('li');
    empty.className = 'sec-empty';
    empty.textContent = 'No identity providers linked.';
    oidcIdentities.appendChild(empty);
  } else {
    for (const row of identities) {
      const li = document.createElement('li');
      li.className = 'sec-item';
      const meta = document.createElement('div');
      meta.className = 'sec-item-meta';
      const title = document.createElement('span');
      title.className = 'sec-item-title';
      title.textContent = PROVIDER_LABELS[row.provider] ?? row.provider;
      const detail = document.createElement('span');
      detail.className = 'auth-hint';
      detail.textContent = row.provider_email || row.provider_username || row.provider_subject;
      meta.append(title, detail);

      const unlinkBtn = document.createElement('button');
      unlinkBtn.type = 'button';
      unlinkBtn.className = 'door-button auth-button-danger sec-small-btn';
      unlinkBtn.textContent = 'Unlink';
      unlinkBtn.addEventListener('click', async () => {
        const res = await fetch('/api/auth/oauth/unlink', {
          method: 'POST',
          credentials: 'same-origin',
          headers: authHeaders(true),
          body: JSON.stringify({ identity_id: row.id }),
        });
        if (!res.ok) {
          showMessage('Could not unlink provider.', 'error');
          return;
        }
        showMessage('Provider unlinked.', 'success');
        await loadAll();
      });
      li.append(meta, unlinkBtn);
      oidcIdentities.appendChild(li);
    }
  }
  oidcLinkButtons.replaceChildren();
  for (const id of providers ?? []) {
    const link = document.createElement('a');
    link.className = 'door-button auth-button-secondary sec-small-btn';
    link.href = `/api/auth/oauth/${encodeURIComponent(id)}/start?intent=link`;
    link.textContent = `Link ${PROVIDER_LABELS[id] ?? id}`;
    oidcLinkButtons.appendChild(link);
  }
  oidcCard.hidden = false;
}

async function loadAll() {
  const statusRes = await fetch('/api/auth/status', { credentials: 'same-origin' });
  const status = await statusRes.json().catch(() => null);
  if (!status || !status.authenticated) {
    window.location.assign('/login/?next=%2Fsecurity%2F');
    return;
  }
  if (emailEl) emailEl.textContent = status.email;
  if (roleEl) roleEl.textContent = status.role;
  if (mfaBadge) {
    if (status.mfa_satisfied) {
      mfaBadge.textContent = status.session_mfa_method
        ? `Verified (${status.session_mfa_method})`
        : (status.mfa_required ? 'Verified' : 'Optional');
      mfaBadge.dataset.tone = 'ok';
    } else {
      mfaBadge.textContent = 'Required for this session';
      mfaBadge.dataset.tone = 'warn';
    }
  }
  if (backLink) backLink.hidden = Boolean(status.mfa_required && !status.mfa_satisfied);
  if (passkeyVerifyBtn) passkeyVerifyBtn.hidden = !(status.passkey_count > 0);
  if (tlsBadge) {
    tlsBadge.textContent = status.pq_tls?.is_post_quantum
      ? `PQ (${status.pq_tls.key_exchange_group})`
      : 'Classical';
    tlsBadge.dataset.tone = status.pq_tls?.is_post_quantum ? 'ok' : 'warn';
  }

  const pkRes = await fetch('/api/auth/passkey/list', { credentials: 'same-origin' });
  if (pkRes.ok) {
    const pkData = await pkRes.json().catch(() => ({ passkeys: [] }));
    renderPasskeys(pkData.passkeys);
  }

  if (totpUnavailable) totpUnavailable.hidden = Boolean(status.totp_configured);
  if (status.totp_configured) {
    if (status.totp_enrolled) {
      if (totpState) totpState.textContent = 'Authenticator app is active and encrypted at rest with ML-KEM-768.';
      if (totpStart) totpStart.hidden = true;
      if (totpManage) totpManage.hidden = false;
      if (recoveryRemaining) {
        recoveryRemaining.textContent = `${status.remaining_recovery_codes ?? 0} unused recovery codes remaining.`;
      }
    } else {
      if (totpState) totpState.textContent = status.totp_pending
        ? 'Authenticator setup started. Confirm your code below, or restart setup if you reloaded this page.'
        : 'No authenticator app enrolled yet.';
      const setupOpen = Boolean(totpSetup && !totpSetup.hidden);
      if (totpStart) totpStart.hidden = setupOpen;
      if (totpEnrollBtn) {
        totpEnrollBtn.textContent = status.totp_pending
          ? 'Restart authenticator setup'
          : 'Set up authenticator app';
      }
      if (totpManage) totpManage.hidden = true;
    }
  } else {
    if (totpState) totpState.textContent = 'Unavailable until PQ_KEM_PRIVATE_SEED_V1 is configured.';
    if (totpStart) totpStart.hidden = true;
    if (totpManage) totpManage.hidden = true;
  }

  const idRes = await fetch('/api/auth/oauth/identities', { credentials: 'same-origin' });
  const idData = idRes.ok ? await idRes.json().catch(() => ({ identities: [] })) : { identities: [] };
  renderOidc(status.oidc_providers, idData.identities);
}

passkeyVerifyBtn?.addEventListener('click', () => {
  void verifyPasskeyForSession().catch(() => showMessage('Passkey verification canceled or failed.', 'error'));
});

passkeyAddForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!window.PublicKeyCredential || !navigator.credentials) {
    showMessage('Passkeys are not supported in this browser.', 'error');
    return;
  }
  const nickname = new FormData(passkeyAddForm).get('nickname');
  if (passkeyAddBtn) passkeyAddBtn.disabled = true;
  try {
    const optRes = await fetch('/api/auth/passkey/register/options', {
      method: 'POST',
      credentials: 'same-origin',
      headers: authHeaders(true),
      body: '{}',
    });
    const optData = await optRes.json().catch(() => ({}));
    if (!optRes.ok || !optData.options) {
      showMessage('Could not start passkey registration.', 'error');
      return;
    }
    const opts = optData.options;
    const credential = await navigator.credentials.create({
      publicKey: {
        ...opts,
        challenge: base64UrlToBytes(opts.challenge),
        user: { ...opts.user, id: base64UrlToBytes(opts.user.id) },
        excludeCredentials: Array.isArray(opts.excludeCredentials)
          ? opts.excludeCredentials.map((c) => ({ ...c, id: base64UrlToBytes(c.id) }))
          : [],
      },
    });
    if (!credential || !(credential instanceof PublicKeyCredential)) return;
    const response = credential.response;
    const transports = typeof response.getTransports === 'function' ? response.getTransports() : undefined;
    const verifyRes = await fetch('/api/auth/passkey/register/verify', {
      method: 'POST',
      credentials: 'same-origin',
      headers: authHeaders(true),
      body: JSON.stringify({
        challenge: opts.challenge,
        nickname: typeof nickname === 'string' && nickname.trim() ? nickname.trim() : undefined,
        response: {
          id: credential.id,
          rawId: bytesToBase64Url(credential.rawId),
          type: credential.type,
          response: {
            clientDataJSON: bytesToBase64Url(response.clientDataJSON),
            attestationObject: bytesToBase64Url(response.attestationObject),
            ...(transports ? { transports } : {}),
          },
        },
      }),
    });
    const verifyData = await verifyRes.json().catch(() => ({}));
    if (!verifyRes.ok) {
      showMessage('Could not register passkey.', 'error');
      return;
    }
    passkeyAddForm.reset();
    showMessage(
      verifyData.post_quantum
        ? 'Post-quantum passkey enrolled. Click "Verify this session" if MFA is required.'
        : 'Passkey enrolled. Click "Verify this session" if MFA is required.',
      'success',
    );
    await loadAll();
  } catch (err) {
    if (err && err.name === 'NotAllowedError') {
      showMessage('Passkey registration was canceled.', 'error');
    } else {
      showMessage('Passkey registration failed.', 'error');
    }
  } finally {
    if (passkeyAddBtn) passkeyAddBtn.disabled = false;
  }
});

totpEnrollBtn?.addEventListener('click', async () => {
  totpEnrollBtn.disabled = true;
  try {
    const res = await fetch('/api/auth/totp/enroll', {
      method: 'POST',
      credentials: 'same-origin',
      headers: authHeaders(true),
      body: '{}',
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showMessage(
        data.error === 'step_up_required'
          ? 'Sign in fresh or verify an existing second step before enrolling TOTP.'
          : 'Could not start authenticator enrollment.',
        'error',
      );
      return;
    }
    latestSecret = data.secret ?? '';
    if (totpSecretEl) totpSecretEl.textContent = latestSecret;
    if (totpUriEl) totpUriEl.textContent = data.otpauth_uri ?? '';
    if (totpSetup) totpSetup.hidden = false;
    if (totpStart) totpStart.hidden = true;
  } finally {
    totpEnrollBtn.disabled = false;
  }
});

copySecretBtn?.addEventListener('click', async () => {
  if (!latestSecret || !navigator.clipboard) return;
  await navigator.clipboard.writeText(latestSecret);
  showMessage('Setup key copied.', 'success');
});

totpConfirmForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const code = new FormData(totpConfirmForm).get('code');
  if (typeof code !== 'string' || !code.trim()) return;
  if (totpConfirmBtn) totpConfirmBtn.disabled = true;
  try {
    const res = await fetch('/api/auth/totp/confirm', {
      method: 'POST',
      credentials: 'same-origin',
      headers: authHeaders(true),
      body: JSON.stringify({ code: code.trim() }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showMessage('Invalid confirmation code. Check your authenticator app and try again.', 'error');
      return;
    }
    if (totpSetup) totpSetup.hidden = true;
    if (Array.isArray(data.recovery_codes)) showRecoveryCodes(data.recovery_codes);
    showMessage('Authenticator confirmed. Verify a code below to satisfy MFA for this session.', 'success');
    await loadAll();
  } finally {
    if (totpConfirmBtn) totpConfirmBtn.disabled = false;
  }
});

copyCodesBtn?.addEventListener('click', async () => {
  if (latestCodes.length === 0 || !navigator.clipboard) return;
  await navigator.clipboard.writeText(latestCodes.join('\n'));
  showMessage('Recovery codes copied.', 'success');
});

totpToggleRecoveryBtn?.addEventListener('click', () => {
  totpUseRecovery = !totpUseRecovery;
  if (totpVerifyLabel) {
    totpVerifyLabel.textContent = totpUseRecovery
      ? 'Recovery code (single use)'
      : 'Verify code (satisfies session MFA & step-up)';
  }
  if (totpVerifyInput) {
    totpVerifyInput.value = '';
    totpVerifyInput.placeholder = totpUseRecovery ? 'xxxx-xxxx-xxxx' : '123456';
  }
  totpToggleRecoveryBtn.textContent = totpUseRecovery
    ? 'Use an authenticator app code instead'
    : 'Use a recovery code instead';
});

totpVerifyForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  const value = totpVerifyInput?.value.trim() ?? '';
  if (!value) return;
  if (totpVerifyBtn) totpVerifyBtn.disabled = true;
  try {
    const body = totpUseRecovery ? { recovery_code: value } : { code: value };
    const res = await fetch('/api/auth/totp/verify', {
      method: 'POST',
      credentials: 'same-origin',
      headers: authHeaders(true),
      body: JSON.stringify(body),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showMessage('Code rejected. Check the code and try again.', 'error');
      return;
    }
    if (data.step_up_token) stepUpToken = data.step_up_token;
    totpVerifyForm.reset();
    showMessage('Session MFA verified.', 'success');
    await loadAll();
  } finally {
    if (totpVerifyBtn) totpVerifyBtn.disabled = false;
  }
});

rotateCodesBtn?.addEventListener('click', async () => {
  const res = await fetch('/api/auth/totp/recovery-codes/rotate', {
    method: 'POST',
    credentials: 'same-origin',
    headers: authHeaders(true),
    body: '{}',
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    showMessage(
      data.error === 'step_up_required'
        ? 'Verify a passkey or authenticator code first to rotate recovery codes.'
        : 'Could not rotate recovery codes.',
      'error',
    );
    return;
  }
  if (Array.isArray(data.recovery_codes)) showRecoveryCodes(data.recovery_codes);
  showMessage('Recovery codes rotated. Save the new codes now.', 'success');
  await loadAll();
});

disableTotpBtn?.addEventListener('click', async () => {
  const res = await fetch('/api/auth/totp', {
    method: 'DELETE',
    credentials: 'same-origin',
    headers: authHeaders(false),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg = data.error === 'step_up_required'
      ? 'Verify a passkey or authenticator code first to disable TOTP.'
      : data.error === 'last_login_method'
        ? 'Cannot disable your last active sign-in method.'
        : 'Could not disable authenticator.';
    showMessage(msg, 'error');
    return;
  }
  if (recoveryDisplay) recoveryDisplay.hidden = true;
  showMessage('Authenticator app disabled.', 'success');
  await loadAll();
});

function safeNextPath(raw) {
  if (!raw || typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) return '/';
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return '/';
  try {
    const parsed = new URL(trimmed, window.location.origin);
    if (parsed.origin !== window.location.origin) return '/';
    if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//')) return '/';
    return parsed.href;
  } catch {
    return '/';
  }
}

const params = new URLSearchParams(window.location.search);
if (backLink) backLink.href = safeNextPath(params.get('next'));
for (const logoutForm of document.querySelectorAll('form[action="/api/auth/logout"]')) {
  logoutForm.addEventListener('submit', (event) => {
    if (logoutForm.dataset.clearing === 'done') return;
    if (typeof indexedDB === 'undefined' || typeof indexedDB.databases !== 'function') return;
    event.preventDefault();
    if (logoutForm.dataset.clearing === 'pending') return;
    logoutForm.dataset.clearing = 'pending';
    const clear = Promise.resolve()
      .then(() => indexedDB.databases())
      .then((dbs) => {
        const removals = dbs
          .filter((db) => db.name && db.name.endsWith('-chat'))
          .map(
            (db) =>
              new Promise((resolve) => {
                const req = indexedDB.deleteDatabase(db.name);
                req.onsuccess = () => resolve();
                req.onerror = () => resolve();
                req.onblocked = () => resolve();
              }),
          );
        return Promise.all(removals);
      })
      .catch(() => undefined);
    const timeout = new Promise((resolve) => setTimeout(resolve, 400));
    void Promise.race([clear, timeout]).finally(() => {
      logoutForm.dataset.clearing = 'done';
      logoutForm.submit();
    });
  });
}
if (params.get('linked')) showMessage(`Linked ${PROVIDER_LABELS[params.get('linked')] ?? params.get('linked')}.`, 'success');
if (params.get('oauth_error')) showMessage('Could not link that identity provider.', 'error');

void loadAll();

export {};
