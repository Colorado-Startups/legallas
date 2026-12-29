// SPDX-License-Identifier: Apache-2.0
// Sign out also forgets quick Ask history on this browser, closes the member's research sockets, and
// revokes the post-quantum session cookie via POST /api/auth/logout. Loaded on every page (Room.astro),
// because a member can sign out from anywhere. All steps run at once, and the browser navigates to
// /login/ when they finish or after CLEAR_TIMEOUT_MS, whichever comes first.
import { RESEARCH_PATHS } from '../../worker/agent/protocol.ts';
import { clearHistory } from './chat-store.ts';
// The Ask drawer's trigger and shortcut ride along: this is the chat script Room.astro loads on every page.
import './ask-drawer.ts';

/** Fallback navigation target for no-JS sign-out links. */
export const LOGOUT = '/logout';
/** Where the browser lands after revoking the session. */
export const LOGIN_AFTER_LOGOUT = '/login/';
/** Never hold sign-out hostage to a stuck database or request. */
export const CLEAR_TIMEOUT_MS = 1500;

/** Asks the room to close this member's research sockets. Resolves whatever happens, never rejects. */
export function researchSignout(doFetch: typeof fetch = fetch): Promise<void> {
  return Promise.resolve()
    .then(() => doFetch(RESEARCH_PATHS.signout, { method: 'POST', credentials: 'same-origin', keepalive: true }))
    .then(() => undefined, () => undefined);
}

/** Revokes the host-only cs_session cookie in D1. Resolves whatever happens, never rejects. */
export function pqSessionLogout(doFetch: typeof fetch = fetch): Promise<void> {
  return Promise.resolve()
    .then(() =>
      doFetch('/api/auth/logout', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { Accept: 'application/json' },
        keepalive: true,
      }),
    )
    .then(() => undefined, () => undefined);
}

/** What sign-out does before leaving; tests pass stand-ins. */
export interface SignoutSteps {
  clear(): Promise<void>;
  research(): Promise<void>;
  logout?(): Promise<void>;
  go(url: string): void;
}

const STEPS: SignoutSteps = {
  clear: clearHistory,
  research: () => researchSignout(),
  logout: () => pqSessionLogout(),
  go: (url) => window.location.assign(url),
};

/** Clears quick Ask history, closes research sockets, revokes the PQ session, then goes to /login/. */
export async function signOut(steps: SignoutSteps = STEPS, timeoutMs = CLEAR_TIMEOUT_MS): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<void>((resolve) => (timer = setTimeout(resolve, timeoutMs)));
  const work = Promise.all([
    steps.clear().catch(() => undefined),
    steps.research().catch(() => undefined),
    (steps.logout ? steps.logout() : Promise.resolve()).catch(() => undefined),
  ]);
  await Promise.race([work, timeout]);
  clearTimeout(timer);
  steps.go(steps.logout ? LOGIN_AFTER_LOGOUT : LOGOUT);
}

if (typeof document !== 'undefined') {
  for (const link of document.querySelectorAll<HTMLAnchorElement>(`a[href="${LOGOUT}"]`)) {
    link.addEventListener('click', (event) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      void signOut();
    });
  }
}
