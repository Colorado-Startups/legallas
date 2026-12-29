// SPDX-License-Identifier: Apache-2.0
// Client script for /login/ (self-hosted post-quantum sign-in).
// Uses textContent/createElement only (zero innerHTML) and strict CSP compliance.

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
  claude: 'Claude',
  chatgpt: 'ChatGPT',
  x: 'X',
  civitai: 'Civitai',
  kaggle: 'Kaggle',
};

const OAUTH_ERRORS = {
  not_invited: 'That email address is not invited to this room.',
  email_unverified: 'Your identity provider did not verify that email address.',
  state_invalid: 'That sign-in attempt expired. Please try again.',
  access_denied: 'Sign-in was canceled.',
  exchange_failed: 'Could not complete sign-in with the provider.',
  provider_unavailable: 'That sign-in provider is not configured for this room.',
  session_required: 'Sign in first before linking another provider.',
};

function sanitizeNext(raw) {
  const fallback = `${window.location.origin}/`;
  if (!raw || typeof raw !== 'string') return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) return fallback;
  if (/[\u0000-\u001f\u007f]/.test(trimmed)) return fallback;
  try {
    const parsed = new URL(trimmed, window.location.origin);
    if (parsed.origin !== window.location.origin) return fallback;
    if (!parsed.pathname.startsWith('/') || parsed.pathname.startsWith('//')) return fallback;
    if (parsed.pathname === '/login' || parsed.pathname === '/login/') return fallback;
    return parsed.href;
  } catch {
    return fallback;
  }
}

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

const msgEl = document.querySelector('[data-auth-message]');
const signinPanel = document.querySelector('[data-signin-panel]');
const mfaPanel = document.querySelector('[data-mfa-panel]');
const alreadyPanel = document.querySelector('[data-already-panel]');
const oidcSection = document.querySelector('[data-oidc-section]');
const oidcList = document.querySelector('[data-oidc-list]');
const tlsBadge = document.querySelector('[data-tls-badge]');
const passkeyBtn = document.querySelector('[data-passkey-signin]');
const mfaPasskeyBtn = document.querySelector('[data-mfa-passkey]');
const magicForm = document.querySelector('[data-magic-form]');
const magicSubmit = document.querySelector('[data-magic-submit]');
const totpForm = document.querySelector('[data-totp-form]');
const totpSubmit = document.querySelector('[data-totp-submit]');
const codeInput = document.querySelector('#mfa-code');
const codeLabel = document.querySelector('[data-mfa-code-label]');
const toggleRecoveryBtn = document.querySelector('[data-toggle-recovery]');
const mfaWho = document.querySelector('[data-mfa-who]');
const signedInWho = document.querySelector('[data-signed-in-who]');
const continueLink = document.querySelector('[data-continue-link]');

const params = new URLSearchParams(window.location.search);
const nextTarget = sanitizeNext(params.get('next'));
let useRecoveryCode = false;

function showMessage(text, tone = 'info') {
  if (!msgEl) return;
  msgEl.textContent = text;
  msgEl.dataset.tone = tone;
  msgEl.hidden = false;
}

function clearMessage() {
  if (!msgEl) return;
  msgEl.hidden = true;
  msgEl.textContent = '';
}

function renderProviders(providers) {
  if (!oidcSection || !oidcList) return;
  if (!Array.isArray(providers) || providers.length === 0) {
    oidcSection.hidden = true;
    return;
  }
  oidcList.replaceChildren();
  for (const id of providers) {
    const link = document.createElement('a');
    link.className = 'door-button auth-button-secondary auth-full';
    const nextUrl = new URL(nextTarget);
    const nextPath = `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`;
    const nextParam = nextPath !== '/' ? `?next=${encodeURIComponent(nextPath)}` : '';
    link.href = `/api/auth/oauth/${encodeURIComponent(id)}/start${nextParam}`;
    link.textContent = `Continue with ${PROVIDER_LABELS[id] ?? id}`;
    oidcList.appendChild(link);
  }
  oidcSection.hidden = false;
}

async function runPasskeyLogin(button) {
  if (!window.PublicKeyCredential || !navigator.credentials) {
    showMessage('Passkeys are not supported in this browser. Use an email sign-in link instead.', 'error');
    return;
  }
  clearMessage();
  if (button) button.disabled = true;
  try {
    const optRes = await fetch('/api/auth/passkey/authenticate/options', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: '{}',
    });
    const optData = await optRes.json().catch(() => ({}));
    if (!optRes.ok || !optData.options) {
      showMessage('Could not start passkey sign-in. Please try again.', 'error');
      return;
    }
    const opts = optData.options;
    const publicKey = {
      ...opts,
      challenge: base64UrlToBytes(opts.challenge),
      allowCredentials: Array.isArray(opts.allowCredentials)
        ? opts.allowCredentials.map((cred) => ({ ...cred, id: base64UrlToBytes(cred.id) }))
        : undefined,
    };
    const assertion = await navigator.credentials.get({ publicKey });
    if (!assertion || !(assertion instanceof PublicKeyCredential)) {
      showMessage('Passkey verification was canceled.', 'error');
      return;
    }
    const response = assertion.response;
    const payload = {
      challenge: opts.challenge,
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
    };
    const verifyRes = await fetch('/api/auth/passkey/authenticate/verify', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const verifyData = await verifyRes.json().catch(() => ({}));
    if (!verifyRes.ok) {
      const errText = verifyData.error === 'not_invited'
        ? 'That email address is not invited to this room.'
        : 'Passkey verification failed. Try again or use another method.';
      showMessage(errText, 'error');
      return;
    }
    window.location.assign(nextTarget);
  } catch (err) {
    if (err && err.name === 'NotAllowedError') {
      showMessage('Passkey sign-in was canceled or timed out.', 'error');
    } else {
      showMessage('Passkey sign-in failed. Please try again.', 'error');
    }
  } finally {
    if (button) button.disabled = false;
  }
}

async function verifyMagicToken(token) {
  showMessage('Verifying your sign-in link...', 'info');
  const res = await fetch('/api/auth/magic-link/verify', {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ token }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const text = data.error === 'not_invited'
      ? 'That email address is not invited to this room.'
      : 'That sign-in link is invalid or expired. Request a new one below.';
    showMessage(text, 'error');
    return false;
  }
  if (data.mfa_required && !data.mfa_satisfied) {
    showMessage('Email verified. Complete your second sign-in step below.', 'success');
    await refreshStatus();
    return true;
  }
  window.location.assign(nextTarget);
  return true;
}

async function refreshStatus() {
  const res = await fetch('/api/auth/status', { credentials: 'same-origin' });
  const status = await res.json().catch(() => null);
  if (!status) {
    showMessage('Unable to check sign-in status. Reload and try again.', 'error');
    return;
  }
  if (tlsBadge) {
    tlsBadge.textContent = status.pq_tls?.is_post_quantum
      ? `Post-quantum edge TLS active (${status.pq_tls.key_exchange_group})`
      : 'Post-quantum auth enabled';
  }
  renderProviders(status.oidc_providers);

  if (continueLink) continueLink.href = nextTarget;
  const securityLink = document.querySelector('a[href^="/security/"]');
  if (securityLink) {
    const nextUrl = new URL(nextTarget);
    const nextPath = `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`;
    securityLink.href = nextPath !== '/' ? `/security/?next=${encodeURIComponent(nextPath)}` : '/security/';
  }

  if (status.authenticated && status.invited === false) {
    if (signinPanel) signinPanel.hidden = false;
    if (mfaPanel) mfaPanel.hidden = true;
    if (alreadyPanel) alreadyPanel.hidden = true;
    showMessage('This room is private. Ask the room owner to invite your email address.', 'error');
    return;
  }

  if (status.authenticated && status.mfa_required && !status.mfa_satisfied) {
    if (signinPanel) signinPanel.hidden = true;
    if (alreadyPanel) alreadyPanel.hidden = true;
    if (mfaPanel) mfaPanel.hidden = false;
    if (mfaWho) mfaWho.textContent = `Signed in as ${status.email}. A second factor is required for this session.`;
    return;
  }

  if (status.authenticated && status.mfa_satisfied) {
    if (signinPanel) signinPanel.hidden = true;
    if (mfaPanel) mfaPanel.hidden = true;
    if (alreadyPanel) alreadyPanel.hidden = false;
    if (signedInWho) signedInWho.textContent = `Signed in as ${status.email}.`;
    return;
  }

  if (signinPanel) signinPanel.hidden = false;
  if (mfaPanel) mfaPanel.hidden = true;
  if (alreadyPanel) alreadyPanel.hidden = true;
}

passkeyBtn?.addEventListener('click', () => { void runPasskeyLogin(passkeyBtn); });
mfaPasskeyBtn?.addEventListener('click', () => { void runPasskeyLogin(mfaPasskeyBtn); });

magicForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearMessage();
  const email = new FormData(magicForm).get('email');
  if (typeof email !== 'string' || !email.trim()) return;
  if (magicSubmit) magicSubmit.disabled = true;
  try {
    const nextUrl = new URL(nextTarget);
    const nextPath = `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}`;
    const res = await fetch('/api/auth/magic-link/request', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: email.trim(), next: nextPath }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = data.error === 'email_unavailable'
        ? 'Email sign-in is not configured on this room yet. Use a passkey instead.'
        : data.error === 'rate-limit'
          ? 'Too many requests. Wait a minute and try again.'
          : 'Enter a valid email address and try again.';
      showMessage(msg, 'error');
      return;
    }
    showMessage(data.message ?? 'If this email is invited to this room, a sign-in link has been sent.', 'success');
  } finally {
    if (magicSubmit) magicSubmit.disabled = false;
  }
});

toggleRecoveryBtn?.addEventListener('click', () => {
  useRecoveryCode = !useRecoveryCode;
  if (codeLabel) codeLabel.textContent = useRecoveryCode ? 'Recovery code' : 'Authenticator app code';
  if (codeInput) {
    codeInput.value = '';
    codeInput.inputMode = useRecoveryCode ? 'text' : 'numeric';
    codeInput.placeholder = useRecoveryCode ? 'xxxx-xxxx-xxxx' : '123456';
  }
  toggleRecoveryBtn.textContent = useRecoveryCode
    ? 'Use an authenticator app code instead'
    : 'Use a recovery code instead';
});

totpForm?.addEventListener('submit', async (event) => {
  event.preventDefault();
  clearMessage();
  const raw = codeInput?.value.trim() ?? '';
  if (!raw) return;
  if (totpSubmit) totpSubmit.disabled = true;
  try {
    const body = useRecoveryCode ? { recovery_code: raw } : { code: raw };
    const res = await fetch('/api/auth/totp/verify', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      showMessage('That code was not accepted. Check the code and try again.', 'error');
      return;
    }
    window.location.assign(nextTarget);
  } finally {
    if (totpSubmit) totpSubmit.disabled = false;
  }
});

async function boot() {
  const oauthError = params.get('oauth_error');
  if (oauthError) {
    showMessage(OAUTH_ERRORS[oauthError] ?? 'Could not complete sign-in.', 'error');
  }
  const magicToken = params.get('token');
  if (magicToken) {
    const cleanUrl = new URL(window.location.href);
    cleanUrl.searchParams.delete('token');
    window.history.replaceState({}, '', cleanUrl.pathname + cleanUrl.search + cleanUrl.hash);
    const handled = await verifyMagicToken(magicToken);
    if (handled) return;
  }
  await refreshStatus();
}

void boot();

export {};
