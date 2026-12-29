// SPDX-License-Identifier: Apache-2.0
// The owner-only management API behind /rooms/. room.ts has already verified Access, the member row and the exact
// same-origin write headers; every route here then requires viewActivity (the owner) and ROOMS_ENABLED, exactly like
// the room preview.
//
//   GET    /api/rooms/manage              rooms, folders, invitations, counts and seats
//   POST   /api/rooms/manage              { name, kind, folders }
//   POST   /api/rooms/:room/folders       { folder }
//   DELETE /api/rooms/:room/folders       { folder }
//   POST   /api/rooms/:room/invites       { email, name?, days? }
//   POST   /api/rooms/:room/revoke        { email }
//   POST   /api/rooms/:room/archive       {}
//   PUT    /api/rooms/:room/versions      { on }
//   GET    /api/invites                   Colympus share contract: members and room guest invites
//   POST   /api/invites                   { roomId, email, role: 'investor'|'counsel', name?, days? }
//   POST   /api/invites/revoke            { roomId, email }
import { canPerform } from '../auth.ts';
import type { RequestContext } from '../env.ts';
import { errorJson, json, readLimited } from '../http.ts';
import { connectLink, readerOfRole } from '../invite.ts';
import { roomHost } from '../room-settings.ts';
import type { Route } from '../router.ts';
import { roomsEnabled } from '../rooms.ts';
import { LEGALLAS_INVITES_SCHEMA } from '../setup-contract.ts';
import {
  addRoomFolder,
  archiveManagedRoom,
  createManagedRoom,
  inviteToRoom,
  listManagedRooms,
  ManageError,
  removeRoomFolder,
  revokeRoomInvite,
  setRoomVersions,
} from '../rooms-manage.ts';

const MAX_BODY = 20_000;

function owner(c: RequestContext): Response | null {
  if (!roomsEnabled(c.env)) return errorJson('not_found', 404);
  return canPerform(c.member.role, 'viewActivity') ? null : errorJson('forbidden', 403);
}

async function body(c: RequestContext): Promise<Record<string, unknown> | Response> {
  if (c.request.method !== 'POST' && c.request.method !== 'PUT' && c.request.method !== 'DELETE') return {};
  if (!/^application\/json\s*(;|$)/i.test(c.request.headers.get('Content-Type') ?? '')) return errorJson('unsupported_media_type', 415);
  const text = await readLimited(c.request, MAX_BODY);
  if (text === null) return errorJson('payload_too_large', 413);
  try {
    const value = JSON.parse(text || '{}') as unknown;
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : errorJson('invalid_json', 400);
  } catch {
    return errorJson('invalid_json', 400);
  }
}

async function respond(c: RequestContext, run: (input: Record<string, unknown>, now: Date, actor: string) => Promise<unknown>, status = 200): Promise<Response> {
  const refused = owner(c);
  if (refused) return refused;
  const input = await body(c);
  if (input instanceof Response) return input;
  try {
    return json(await run(input, new Date(), c.member.email), status);
  } catch (error) {
    if (error instanceof ManageError) return errorJson(error.code, error.status);
    throw error;
  }
}

export const roomsOwnerRoutes: Route[] = [
  { method: 'GET', path: '/api/rooms/manage', handler: async (c) => respond(c, async (_input, now) => listManagedRooms(c.env.DB, now)) },
  { method: 'POST', path: '/api/rooms/manage', handler: async (c) => respond(c, (input, now, actor) => createManagedRoom(c.env.DB, { name: input.name, kind: input.kind, folders: input.folders }, now, actor), 201) },
  { method: 'POST', path: '/api/rooms/:room/folders', handler: async (c) => respond(c, (input, _now, actor) => addRoomFolder(c.env.DB, c.params.room!, input.folder, actor), 201) },
  { method: 'DELETE', path: '/api/rooms/:room/folders', handler: async (c) => respond(c, (input, now, actor) => removeRoomFolder(c.env.DB, c.params.room!, input.folder, now, actor)) },
  { method: 'POST', path: '/api/rooms/:room/invites', handler: async (c) => respond(c, (input, now, actor) => inviteToRoom(c.env.DB, c.params.room!, { email: input.email, name: input.name, days: input.days }, now, actor), 201) },
  { method: 'POST', path: '/api/rooms/:room/revoke', handler: async (c) => respond(c, (input, now, actor) => revokeRoomInvite(c.env.DB, c.params.room!, input.email, now, actor)) },
  { method: 'POST', path: '/api/rooms/:room/archive', handler: async (c) => respond(c, (_input, now, actor) => archiveManagedRoom(c.env.DB, c.params.room!, now, actor)) },
  { method: 'PUT', path: '/api/rooms/:room/versions', handler: async (c) => respond(c, (input, now, actor) => setRoomVersions(c.env.DB, c.params.room!, input.on, now, actor)) },
  {
    method: 'GET',
    path: '/api/invites',
    handler: async (c) => {
      if (!canPerform(c.member.role, 'viewActivity')) return errorJson('forbidden', 403);
      const members = await c.env.DB.prepare('SELECT email, role, name, added_at FROM members ORDER BY email').all<{
        email: string; role: string; name: string | null; added_at: string;
      }>();
      const enabled = roomsEnabled(c.env);
      const managed = enabled ? await listManagedRooms(c.env.DB, new Date()) : null;
      return json({
        schema: LEGALLAS_INVITES_SCHEMA,
        roomsEnabled: enabled,
        members: members.results,
        rooms: managed ? managed.rooms : [],
      });
    },
  },
  {
    method: 'POST',
    path: '/api/invites',
    handler: async (c) => {
      if (!canPerform(c.member.role, 'viewActivity')) return errorJson('forbidden', 403);
      if (!roomsEnabled(c.env)) return errorJson('not_found', 404);
      const input = await body(c);
      if (input instanceof Response) return input;
      const roomId = typeof input.roomId === 'string' ? input.roomId.trim() : '';
      if (!roomId) return errorJson('invalid_room', 400);
      if (input.role !== 'investor' && input.role !== 'counsel') return errorJson('invalid_role', 400);
      const role = input.role;
      const room = await c.env.DB.prepare("SELECT id, kind, archived_at FROM rooms WHERE id = ?1 AND kind IN ('deal', 'matter')")
        .bind(roomId)
        .first<{ id: string; kind: 'deal' | 'matter'; archived_at: string | null }>();
      if (!room || room.archived_at !== null) return errorJson('not_found', 404);
      if ((room.kind === 'deal' && role !== 'investor') || (room.kind === 'matter' && role !== 'counsel')) {
        return errorJson('role_mismatch', 400);
      }
      try {
        const invite = await inviteToRoom(
          c.env.DB,
          roomId,
          { email: input.email, name: input.name, days: input.days },
          new Date(),
          c.member.email,
        );
        return json(
          {
            schema: LEGALLAS_INVITES_SCHEMA,
            roomId,
            role,
            invite,
            share: {
              roomUrl: `https://${roomHost}/`,
              connectUrl: connectLink(readerOfRole(role)),
              message: invite.inviteMessage,
            },
          },
          201,
        );
      } catch (error) {
        if (error instanceof ManageError) return errorJson(error.code, error.status);
        throw error;
      }
    },
  },
  {
    method: 'POST',
    path: '/api/invites/revoke',
    handler: async (c) => {
      if (!canPerform(c.member.role, 'viewActivity')) return errorJson('forbidden', 403);
      if (!roomsEnabled(c.env)) return errorJson('not_found', 404);
      const input = await body(c);
      if (input instanceof Response) return input;
      const roomId = typeof input.roomId === 'string' ? input.roomId.trim() : '';
      if (!roomId) return errorJson('invalid_room', 400);
      try {
        const revoked = await revokeRoomInvite(c.env.DB, roomId, input.email, new Date(), c.member.email);
        return json({ schema: LEGALLAS_INVITES_SCHEMA, roomId, revoked });
      } catch (error) {
        if (error instanceof ManageError) return errorJson(error.code, error.status);
        throw error;
      }
    },
  },
];
