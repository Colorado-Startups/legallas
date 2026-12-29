// SPDX-License-Identifier: Apache-2.0
// Colympus Desktop Setup Contract (LG-3): versioned schemas for room deployment bundles,
// post-quantum secret bindings (matching character-kit-core room_deploy.rs), optional OIDC
// provider env keys, non-secret /health payloads, and role-scoped /api/invites responses.

export const LEGALLAS_SETUP_SCHEMA = 'colorado-startups.legallas-setup/v1';
export const LEGALLAS_ROOM_BUNDLE_SCHEMA = 'colorado-startups.legallas-room-bundle/v1';
export const LEGALLAS_INVITES_SCHEMA = 'colorado-startups.legallas-invites/v1';

export type RoomWorkerRole = 'web' | 'mcp' | 'backup';

export interface PqSecretSpec {
  readonly name: 'PQ_SIGNING_SEED_V2' | 'PQ_KEM_PRIVATE_SEED_V1' | 'PASSWORD_PEPPER' | 'PQ_VERIFY_KEYS_V2';
  readonly workers: readonly RoomWorkerRole[];
  readonly encoding: 'base64url-seed-32' | 'base64url-seed-64' | 'random-secret-32' | 'jwks-json';
  readonly required: true;
  readonly publicOnly: boolean;
  readonly description: string;
}

/** Ordered metadata for the four CK-8 post-quantum room secrets. */
export const PQ_SECRET_SCHEMA: readonly PqSecretSpec[] = [
  {
    name: 'PQ_SIGNING_SEED_V2',
    workers: ['web'],
    encoding: 'base64url-seed-32',
    required: true,
    publicOnly: false,
    description: 'ML-DSA-65 raw signing seed for step-up proofs and MCP handoff assertions.',
  },
  {
    name: 'PQ_KEM_PRIVATE_SEED_V1',
    workers: ['web'],
    encoding: 'base64url-seed-64',
    required: true,
    publicOnly: false,
    description: 'ML-KEM-768 private seed for encrypting TOTP MFA secrets at rest.',
  },
  {
    name: 'PASSWORD_PEPPER',
    workers: ['web'],
    encoding: 'random-secret-32',
    required: true,
    publicOnly: false,
    description: 'HMAC-SHA256 pepper for recovery codes and password hashes.',
  },
  {
    name: 'PQ_VERIFY_KEYS_V2',
    workers: ['web', 'mcp'],
    encoding: 'jwks-json',
    required: true,
    publicOnly: true,
    description: 'Public-only ML-DSA-65 JWKS verifying room-to-MCP handoff assertions.',
  },
] as const;

export type OAuthProviderKey = 'google' | 'microsoft' | 'apple' | 'github' | 'linkedin';

export interface OAuthProviderEnvSpec {
  readonly provider: OAuthProviderKey;
  readonly requiredSecrets: readonly string[];
  readonly callbackPath: string;
}

/** Optional third-party OIDC provider env contract for legallas-web only. */
export const OAUTH_ENV_CONTRACT = {
  sharedSecret: 'OAUTH_STATE_SECRET',
  callbackPathTemplate: '/api/auth/oauth/:provider/callback',
  providers: [
    {
      provider: 'google',
      requiredSecrets: ['GOOGLE_OAUTH_CLIENT_ID', 'GOOGLE_OAUTH_CLIENT_SECRET'],
      callbackPath: '/api/auth/oauth/google/callback',
    },
    {
      provider: 'microsoft',
      requiredSecrets: ['MICROSOFT_OAUTH_CLIENT_ID', 'MICROSOFT_OAUTH_CLIENT_SECRET'],
      callbackPath: '/api/auth/oauth/microsoft/callback',
    },
    {
      provider: 'apple',
      requiredSecrets: ['APPLE_CLIENT_ID', 'APPLE_TEAM_ID', 'APPLE_KEY_ID', 'APPLE_PRIVATE_KEY'],
      callbackPath: '/api/auth/oauth/apple/callback',
    },
    {
      provider: 'github',
      requiredSecrets: ['GITHUB_OAUTH_CLIENT_ID', 'GITHUB_OAUTH_CLIENT_SECRET'],
      callbackPath: '/api/auth/oauth/github/callback',
    },
    {
      provider: 'linkedin',
      requiredSecrets: ['LINKEDIN_OAUTH_CLIENT_ID', 'LINKEDIN_OAUTH_CLIENT_SECRET'],
      callbackPath: '/api/auth/oauth/linkedin/callback',
    },
  ] as readonly OAuthProviderEnvSpec[],
} as const;

export interface WebHealthEnv {
  PQ_SIGNING_SEED_V2?: string;
  PQ_KEM_PRIVATE_SEED_V1?: string;
  PASSWORD_PEPPER?: string;
  PQ_VERIFY_KEYS_V2?: string;
  REQUIRE_MFA?: string;
  ROOMS_ENABLED?: string;
  OAUTH_STATE_SECRET?: string;
  GOOGLE_OAUTH_CLIENT_ID?: string;
  GOOGLE_OAUTH_CLIENT_SECRET?: string;
  MICROSOFT_OAUTH_CLIENT_ID?: string;
  MICROSOFT_OAUTH_CLIENT_SECRET?: string;
  APPLE_CLIENT_ID?: string;
  APPLE_TEAM_ID?: string;
  APPLE_KEY_ID?: string;
  APPLE_PRIVATE_KEY?: string;
  GITHUB_OAUTH_CLIENT_ID?: string;
  GITHUB_OAUTH_CLIENT_SECRET?: string;
  LINKEDIN_OAUTH_CLIENT_ID?: string;
  LINKEDIN_OAUTH_CLIENT_SECRET?: string;
}

export interface McpHealthEnv {
  PQ_VERIFY_KEYS_V2?: string;
  REQUIRE_MFA?: string;
}

export interface WebHealthPayload {
  ok: true;
  service: 'legallas-web';
  schema: typeof LEGALLAS_SETUP_SCHEMA;
  auth: {
    mode: 'pq-self-hosted';
    signing_ready: boolean;
    kem_ready: boolean;
    pepper_ready: boolean;
    verify_keys_ready: boolean;
    mfa_required: boolean;
    oauth_providers: OAuthProviderKey[];
  };
  rooms_enabled: boolean;
}

export interface McpHealthPayload {
  ok: true;
  service: 'legallas-mcp';
  schema: typeof LEGALLAS_SETUP_SCHEMA;
  auth: {
    mode: 'pq-handoff';
    verify_keys_ready: boolean;
    mfa_required: boolean;
  };
}

function present(value: string | undefined): boolean {
  return typeof value === 'string' && value.trim().length > 0;
}

/** Lists OIDC provider keys whose required env bindings are all non-empty. Never returns values. */
export function configuredOAuthProviderKeys(env: WebHealthEnv): OAuthProviderKey[] {
  if (!present(env.OAUTH_STATE_SECRET)) return [];
  const record = env as Readonly<Record<string, string | undefined>>;
  return OAUTH_ENV_CONTRACT.providers
    .filter((spec) => spec.requiredSecrets.every((key) => present(record[key])))
    .map((spec) => spec.provider);
}

/** Non-secret health payload for GET/HEAD /health on legallas-web. */
export function buildWebHealthPayload(env: WebHealthEnv): WebHealthPayload {
  return {
    ok: true,
    service: 'legallas-web',
    schema: LEGALLAS_SETUP_SCHEMA,
    auth: {
      mode: 'pq-self-hosted',
      signing_ready: present(env.PQ_SIGNING_SEED_V2),
      kem_ready: present(env.PQ_KEM_PRIVATE_SEED_V1),
      pepper_ready: present(env.PASSWORD_PEPPER),
      verify_keys_ready: present(env.PQ_VERIFY_KEYS_V2),
      mfa_required: env.REQUIRE_MFA === '1',
      oauth_providers: configuredOAuthProviderKeys(env),
    },
    rooms_enabled: env.ROOMS_ENABLED === '1',
  };
}

/** Non-secret health payload for GET/HEAD /health on legallas-mcp. */
export function buildMcpHealthPayload(env: McpHealthEnv): McpHealthPayload {
  return {
    ok: true,
    service: 'legallas-mcp',
    schema: LEGALLAS_SETUP_SCHEMA,
    auth: {
      mode: 'pq-handoff',
      verify_keys_ready: present(env.PQ_VERIFY_KEYS_V2),
      mfa_required: env.REQUIRE_MFA === '1',
    },
  };
}

/** Builds a no-store JSON (or empty HEAD) response for /health probes. */
export function healthResponse(request: Request, payload: WebHealthPayload | McpHealthPayload): Response {
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response(JSON.stringify({ error: 'method_not_allowed' }), {
      status: 405,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        Allow: 'GET, HEAD',
      },
    });
  }
  return new Response(request.method === 'HEAD' ? null : JSON.stringify(payload), {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
    },
  });
}
