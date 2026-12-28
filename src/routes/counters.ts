import { Hono } from 'hono';
import { and, asc, eq, sql } from 'drizzle-orm';
import { createCounterSchema, updateCounterSchema } from '../shared/index.js';
import type { AppEnv } from '../types/env.js';
import { counters, events, eventUserAssignments, moiEntries, users } from '../db/schema.js';
import { requireAuth, verifyEventAccess } from '../middleware/auth.js';
import { hashPassword, newId } from '../utils/crypto.js';
import { recordAuditLog } from '../services/audit.js';

export const counterRoutes = new Hono<AppEnv>();

counterRoutes.use('*', requireAuth);

counterRoutes.get('/events/:id/counters', async (c) => {
  const eventId = c.req.param('id')!;
  const user = c.get('user')!;
  const db = c.get('db');

  const access = await verifyEventAccess(db, user, eventId);
  if (!access.allowed) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const conditions = [eq(counters.eventId, eventId)];
  if (user.role === 'counter' && access.counterId) {
    conditions.push(eq(counters.id, access.counterId));
  }

  const rows = await db
    .select({
      id: counters.id,
      eventId: counters.eventId,
      counterName: counters.counterName,
      userId: counters.userId,
      operatorName: users.name,
      username: users.username,
      isActive: counters.isActive,
      userActive: users.isActive,
      canEditOwnEntries: users.canEditOwnEntries,
      createdAt: counters.createdAt,
    })
    .from(counters)
    .innerJoin(users, eq(counters.userId, users.id))
    .where(and(...conditions))
    .orderBy(asc(counters.counterName));

  const enriched = await Promise.all(
    rows.map(async (row) => {
      const stats = await db
        .select({
          entryCount: sql<number>`coalesce(sum(case when ${moiEntries.status} = 'valid' then 1 else 0 end), 0)`,
          totalPaise: sql<number>`coalesce(sum(case when ${moiEntries.status} = 'valid' then ${moiEntries.amountPaise} else 0 end), 0)`,
        })
        .from(moiEntries)
        .where(eq(moiEntries.counterId, row.id))
        .get();

      return {
        ...row,
        entryCount: Number(stats?.entryCount ?? 0),
        totalPaise: Number(stats?.totalPaise ?? 0),
      };
    })
  );

  return c.json({ counters: enriched });
});

counterRoutes.post('/events/:id/counters', async (c) => {
  const eventId = c.req.param('id')!;
  const user = c.get('user')!;
  const db = c.get('db');

  if (user.role === 'counter') {
    return c.json({ error: 'Forbidden' }, 403);
  }
  if (user.role === 'organiser') {
    const access = await verifyEventAccess(db, user, eventId);
    if (!access.allowed || !user.canManageCounters) {
      return c.json({ error: 'Forbidden: you do not have permission to manage counters' }, 403);
    }
  }

  const ev = await db.select().from(events).where(eq(events.id, eventId)).get();
  if (!ev) {
    return c.json({ error: 'Event not found' }, 404);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = createCounterSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid counter payload' }, 400);
  }

  const existingUsername = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, parsed.data.username))
    .get();
  if (existingUsername) {
    return c.json({ error: 'Username already exists' }, 409);
  }

  const existingCounterName = await db
    .select({ id: counters.id })
    .from(counters)
    .where(and(eq(counters.eventId, eventId), eq(counters.counterName, parsed.data.counterName)))
    .get();
  if (existingCounterName) {
    return c.json({ error: 'Counter name already exists for this event' }, 409);
  }

  const userId = newId();
  const counterId = newId();
  const passwordHash = await hashPassword(parsed.data.password);

  await db.insert(users).values({
    id: userId,
    name: parsed.data.operatorName,
    username: parsed.data.username,
    passwordHash,
    role: 'counter',
    isActive: parsed.data.isActive,
    canEditOwnEntries: parsed.data.canEditOwnEntries,
  });

  await db.insert(counters).values({
    id: counterId,
    eventId,
    counterName: parsed.data.counterName,
    userId,
    isActive: parsed.data.isActive,
  });

  await db.insert(eventUserAssignments).values({
    id: newId(),
    eventId,
    userId,
    assignmentRole: 'counter',
  });

  await recordAuditLog({
    db,
    userId: user.id,
    eventId,
    action: 'CREATE_COUNTER',
    entityType: 'counter',
    entityId: counterId,
    newValue: {
      counterName: parsed.data.counterName,
      operatorName: parsed.data.operatorName,
      username: parsed.data.username,
    },
  });

  return c.json(
    {
      counter: {
        id: counterId,
        eventId,
        counterName: parsed.data.counterName,
        userId,
        operatorName: parsed.data.operatorName,
        username: parsed.data.username,
        isActive: parsed.data.isActive,
        canEditOwnEntries: parsed.data.canEditOwnEntries,
      },
    },
    201
  );
});

counterRoutes.patch('/counters/:id', async (c) => {
  const counterId = c.req.param('id')!;
  const user = c.get('user')!;
  const db = c.get('db');

  if (user.role === 'counter') {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const counterRow = await db.select().from(counters).where(eq(counters.id, counterId)).get();
  if (!counterRow) {
    return c.json({ error: 'Counter not found' }, 404);
  }

  if (user.role === 'organiser') {
    const access = await verifyEventAccess(db, user, counterRow.eventId);
    if (!access.allowed || !user.canManageCounters) {
      return c.json({ error: 'Forbidden' }, 403);
    }
  }

  const body = await c.req.json().catch(() => null);
  const parsed = updateCounterSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid update payload' }, 400);
  }

  const counterUpdates: Partial<typeof counters.$inferInsert> = {};
  if (parsed.data.counterName !== undefined) counterUpdates.counterName = parsed.data.counterName;
  if (parsed.data.isActive !== undefined) counterUpdates.isActive = parsed.data.isActive;
  if (Object.keys(counterUpdates).length > 0) {
    await db.update(counters).set(counterUpdates).where(eq(counters.id, counterId));
  }

  const userUpdates: Partial<typeof users.$inferInsert> = {
    updatedAt: new Date().toISOString(),
  };
  if (parsed.data.operatorName !== undefined) userUpdates.name = parsed.data.operatorName;
  if (parsed.data.isActive !== undefined) userUpdates.isActive = parsed.data.isActive;
  if (parsed.data.canEditOwnEntries !== undefined) userUpdates.canEditOwnEntries = parsed.data.canEditOwnEntries;
  if (parsed.data.password !== undefined) {
    userUpdates.passwordHash = await hashPassword(parsed.data.password);
  }

  await db.update(users).set(userUpdates).where(eq(users.id, counterRow.userId));

  await recordAuditLog({
    db,
    userId: user.id,
    eventId: counterRow.eventId,
    action: 'UPDATE_COUNTER',
    entityType: 'counter',
    entityId: counterId,
    newValue: {
      counterName: parsed.data.counterName ?? counterRow.counterName,
      isActive: parsed.data.isActive ?? counterRow.isActive,
      passwordReset: Boolean(parsed.data.password),
    },
  });

  return c.json({ ok: true });
});
