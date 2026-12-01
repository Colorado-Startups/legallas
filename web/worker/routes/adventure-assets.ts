// SPDX-License-Identifier: Apache-2.0
// Authenticated R2 slot delivery for Adventure 3D assets (avatar.glb, table.glb). Keeps the Apache-2.0 repository
// binary-free while allowing private rooms to serve R2-backed GLB meshes behind Cloudflare Access.
import { canPerform } from '../auth.ts';
import type { RequestContext } from '../env.ts';
import { errorJson, json } from '../http.ts';
import type { Route } from '../router.ts';

export const ADVENTURE_ASSET_SLOTS: Readonly<Record<string, string>> = {
  avatar: 'assets/3d/avatar.glb',
  table: 'assets/3d/table.glb',
};

async function listAdventureAssets(c: RequestContext): Promise<Response> {
  if (!canPerform(c.member.role, 'view')) return errorJson('forbidden', 403);
  const files = c.env.FILES;
  const entries = await Promise.all(
    Object.entries(ADVENTURE_ASSET_SLOTS).map(async ([slot, key]) => [slot, Boolean(files && (await files.head(key)))] as const),
  );
  return json({ slots: Object.fromEntries(entries) });
}

async function getAdventureAsset(c: RequestContext): Promise<Response> {
  if (!canPerform(c.member.role, 'view')) return errorJson('forbidden', 403);
  const slot = c.params.slot ?? '';
  const key = Object.hasOwn(ADVENTURE_ASSET_SLOTS, slot) ? ADVENTURE_ASSET_SLOTS[slot]! : null;
  if (!key || !c.env.FILES) return errorJson('not_found', 404);

  const object = await c.env.FILES.get(key);
  if (!object) return errorJson('not_found', 404);

  const ifNoneMatch = c.request.headers.get('If-None-Match');
  if (ifNoneMatch && object.httpEtag && ifNoneMatch.includes(object.httpEtag)) {
    return new Response(null, { status: 304, headers: { ETag: object.httpEtag } });
  }

  return new Response(object.body, {
    status: 200,
    headers: {
      'Content-Type': 'model/gltf-binary',
      ...(object.httpEtag ? { ETag: object.httpEtag } : {}),
    },
  });
}

export const routes: Route[] = [
  { method: 'GET', path: '/api/adventure/assets', handler: listAdventureAssets },
  { method: 'GET', path: '/api/adventure/assets/:slot', handler: getAdventureAsset },
];
