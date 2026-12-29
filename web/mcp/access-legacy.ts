// SPDX-License-Identifier: Apache-2.0
// Temporary MCP-only Cloudflare Access JWT verifier.
// legallas-web cut over to self-hosted post-quantum auth in PQ-Auth-2; legallas-mcp keeps this
// helper until PQ-Auth-3 replaces /authorize and /connections with ML-DSA-65 handoff assertions.
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';
import { normalizeEmail } from '../worker/email.ts';
import { hasSecondFactor } from '../worker/mfa.ts';

type LegacyAccessEnv = {
  TEAM_DOMAIN?: string;
  ACCESS_AUD?: string;
  ALLOW_DEV_IDENTITY?: string;
  DEV_IDENTITY_EMAIL?: string;
};

const LOCAL_HOSTS: ReadonlySet<string> = new Set(['localhost', '127.0.0.1', '[::1]']);
const keySets = new Map<string, JWTVerifyGetKey>();

function accessKeys(teamDomain: string): JWTVerifyGetKey {
  let keys = keySets.get(teamDomain);
  if (!keys) {
    keys = createRemoteJWKSet(new URL('/cdn-cgi/access/certs', teamDomain));
    keySets.set(teamDomain, keys);
  }
  return keys;
}

export interface AccessIdentity {
  email: string;
  sub: string | null;
  iat: number | null;
  country: string | null;
  secondFactor: boolean | null;
}

const COUNTRY = /^[A-Z]{2}$/;
const MAX_SUB = 128;

/**
 * Legacy Cloudflare Access JWT check used only by legallas-mcp until PQ-Auth-3.
 * Fails closed on missing config, missing/forged/expired/wrong-audience token, or missing email.
 */
export async function verifyAccessIdentity(
  request: Request,
  env: LegacyAccessEnv,
  getKey?: JWTVerifyGetKey,
): Promise<AccessIdentity | null> {
  const { hostname } = new URL(request.url);
  if (env.ALLOW_DEV_IDENTITY === '1' && LOCAL_HOSTS.has(hostname)) {
    const email = normalizeEmail(env.DEV_IDENTITY_EMAIL);
    return email ? { email, sub: null, iat: null, country: null, secondFactor: null } : null;
  }

  const teamDomain = env.TEAM_DOMAIN?.trim().replace(/\/+$/, '');
  const audiences = (env.ACCESS_AUD ?? '').split(',').map((aud) => aud.trim()).filter(Boolean);
  if (!teamDomain || audiences.length === 0) return null;

  const token = request.headers.get('Cf-Access-Jwt-Assertion');
  if (!token) return null;

  try {
    const { payload } = await jwtVerify(token, getKey ?? accessKeys(teamDomain), {
      issuer: teamDomain,
      audience: audiences,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'iat', 'email'],
      clockTolerance: 5,
    });
    const email = normalizeEmail(payload.email);
    if (!email) return null;
    const { sub, iat, country, amr } = payload;
    return {
      email,
      sub: typeof sub === 'string' && sub.length > 0 && sub.length <= MAX_SUB ? sub : null,
      iat: Number.isSafeInteger(iat) ? (iat as number) : null,
      country: typeof country === 'string' && COUNTRY.test(country) ? country : null,
      secondFactor: hasSecondFactor(amr),
    };
  } catch {
    return null;
  }
}
