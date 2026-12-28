import { and, eq, isNull } from 'drizzle-orm';
import { getCookie } from 'hono/cookie';
import type { Context, Next } from 'hono';
import type { AuthUser, UserRole } from '../shared/index.js';
import type { AppEnv } from '../types/env.js';
import type { Database } from '../db/client.js';
import { counters, events, eventUserAssignments, sessions, users } from '../db/schema.js';
import { hmacSha256Hex } from '../utils/crypto.js';

export const SESSION_COOKIE_NAME = 'moi_session';

export async function buildAuthUser(db: Database, userRow: typeof users.$inferSelect): Promise<AuthUser> {
  const base: AuthUser = {
    id: userRow.id,
    name: userRow.name,
    username: userRow.username,
    email: userRow.email,
    phoneNumber: userRow.phoneNumber,
    role: userRow.role,
    isActive: userRow.isActive,
    canManageCounters: userRow.canManageCounters,
    canCloseEvents: userRow.canCloseEvents,
    canEditOwnEntries: userRow.canEditOwnEntries,
  };

  if (userRow.role === 'counter') {
    const counterRow = await db
      .select({
        counterId: counters.id,
        counterName: counters.counterName,
        counterActive: counters.isActive,
        eventId: counters.eventId,
        eventName: events.eventName,
      })
      .from(counters)
      .innerJoin(events, eq(counters.eventId, events.id))
      .where(eq(counters.userId, userRow.id))
      .get();

    if (counterRow) {
      base.assignedCounterId = counterRow.counterId;
      base.assignedCounterName = counterRow.counterName;
      base.assignedEventId = counterRow.eventId;
      base.assignedEventName = counterRow.eventName;
    }
  }

  return base;
}

export async function attachSession(c: Context<AppEnv>, next: Next) {
  const token = getCookie(c, SESSION_COOKIE_NAME);
  c.set('user', null);
  c.set('sessionId', null);

  if (!token) {
    return next();
  }

  const db = c.get('db');
  const secret = c.env.SESSION_SECRET || 'dev-session-secret';
  const tokenHash = await hmacSha256Hex(secret, token);

  const sessionRow = await db
    .select()
    .from(sessions)
    .where(and(eq(sessions.tokenHash, tokenHash), isNull(sessions.revokedAt)))
    .get();

  if (!sessionRow) {
    return next();
  }

  if (new Date(sessionRow.expiresAt).getTime() <= Date.now()) {
    return next();
  }

  const userRow = await db.select().from(users).where(eq(users.id, sessionRow.userId)).get();
  if (!userRow || !userRow.isActive) {
    return next();
  }

  const authUser = await buildAuthUser(db, userRow);
  c.set('user', authUser);
  c.set('sessionId', sessionRow.id);

  return next();
}

export async function requireAuth(c: Context<AppEnv>, next: Next) {
  const user = c.get('user');
  if (!user) {
    return c.json({ error: 'Authentication required' }, 401);
  }
  return next();
}

export function requireRole(...allowedRoles: UserRole[]) {
  return async (c: Context<AppEnv>, next: Next) => {
    const user = c.get('user');
    if (!user) {
      return c.json({ error: 'Authentication required' }, 401);
    }
    if (!allowedRoles.includes(user.role)) {
      return c.json({ error: 'Forbidden: insufficient permissions' }, 403);
    }
    return next();
  };
}

export async function verifyEventAccess(
  db: Database,
  user: AuthUser,
  eventId: string
): Promise<{ allowed: boolean; counterId?: string }> {
  if (user.role === 'admin') {
    return { allowed: true };
  }

  if (user.role === 'organiser') {
    const assignment = await db
      .select()
      .from(eventUserAssignments)
      .where(
        and(
          eq(eventUserAssignments.eventId, eventId),
          eq(eventUserAssignments.userId, user.id),
          eq(eventUserAssignments.assignmentRole, 'organiser')
        )
      )
      .get();
    return { allowed: Boolean(assignment) };
  }

  if (user.role === 'counter') {
    const counterRow = await db
      .select()
      .from(counters)
      .where(
        and(
          eq(counters.eventId, eventId),
          eq(counters.userId, user.id),
          eq(counters.isActive, true)
        )
      )
      .get();
    if (!counterRow) return { allowed: false };
    return { allowed: true, counterId: counterRow.id };
  }

  return { allowed: false };
}
