// SPDX-License-Identifier: Apache-2.0
// REQUIRE_MFA: controls whether the room (worker/room.ts, worker/pq-auth.ts) and the AI sign-in
// (mcp/authorize.ts, mcp/pq-handoff.ts) require per-session strong-factor proof (passkey, TOTP, or
// recovery code) beyond email magic-link sign-in alone. Off unless exactly "1".
import type { Env } from './env.ts';

export type MfaSetting = Pick<Env, 'REQUIRE_MFA'>;

/** The values REQUIRE_MFA may hold; unset reads as "0". worker/config.test.ts and mcp/config.test.ts hold the configs to them. */
export const MFA_SETTINGS: readonly string[] = ['0', '1'];

/** Whether this isolate has logged mfa_setting_invalid, so a typo logs once, not on every request. */
let warnedInvalid = false;

/**
 * Whether the room requires a second factor: REQUIRE_MFA is exactly "1". Any value but "0", "1" or unset (such as
 * "true" or " 1") leaves it off, and logs mfa_setting_invalid once per isolate (never the value), so a typo that
 * leaves MFA off shows in the Worker's logs.
 */
export function mfaRequired(env: MfaSetting): boolean {
  const value = env.REQUIRE_MFA;
  if (value !== undefined && !MFA_SETTINGS.includes(value) && !warnedInvalid) {
    warnedInvalid = true;
    console.warn('mfa_setting_invalid');
  }
  return value === '1';
}

/**
 * Whether REQUIRE_MFA refuses this identity. `secondFactor` is null only for the localhost dev identity (auth.ts),
 * which has no PQ session and is never refused.
 */
export function lacksSecondFactor(identity: { secondFactor: boolean | null }, env: MfaSetting): boolean {
  return mfaRequired(env) && identity.secondFactor === false;
}
