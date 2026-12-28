import { Hono } from 'hono';
import { and, desc, eq, inArray, like, sql } from 'drizzle-orm';
import type { AppEnv } from '../types/env.js';
import { eventUserAssignments, moiEntries } from '../db/schema.js';
import { requireAuth, verifyEventAccess } from '../middleware/auth.js';

export const suggestionRoutes = new Hono<AppEnv>();

suggestionRoutes.use('*', requireAuth);

suggestionRoutes.get('/events/:id/suggestions/guests', async (c) => {
  const eventId = c.req.param('id')!;
  const user = c.get('user')!;
  const db = c.get('db');

  const access = await verifyEventAccess(db, user, eventId);
  if (!access.allowed) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const q = (c.req.query('q') ?? '').trim();
  if (!q) {
    return c.json({ names: [] });
  }

  const pattern = `%${q}%`;

  // Scope suggestions by role & event access permissions
  let eventCondition = eq(moiEntries.eventId, eventId);
  if (user.role === 'admin') {
    // Admin can get suggestions across all events, prioritizing current event
    const rows = await db
      .select({
        guestName: moiEntries.guestName,
        freq: sql<number>`count(*)`,
        latest: sql<string>`max(${moiEntries.createdAt})`,
      })
      .from(moiEntries)
      .where(and(eq(moiEntries.status, 'valid'), like(moiEntries.guestName, pattern)))
      .groupBy(sql`lower(trim(${moiEntries.guestName}))`)
      .orderBy(desc(sql`count(*)`), desc(sql`max(${moiEntries.createdAt})`))
      .limit(8);

    return c.json({ names: rows.map((r) => r.guestName) });
  }

  if (user.role === 'organiser') {
    const assigned = await db
      .select({ eventId: eventUserAssignments.eventId })
      .from(eventUserAssignments)
      .where(eq(eventUserAssignments.userId, user.id));
    const eventIds = assigned.map((a) => a.eventId);
    if (eventIds.length > 0) {
      const rows = await db
        .select({
          guestName: moiEntries.guestName,
          freq: sql<number>`count(*)`,
          latest: sql<string>`max(${moiEntries.createdAt})`,
        })
        .from(moiEntries)
        .where(
          and(
            inArray(moiEntries.eventId, eventIds),
            eq(moiEntries.status, 'valid'),
            like(moiEntries.guestName, pattern)
          )
        )
        .groupBy(sql`lower(trim(${moiEntries.guestName}))`)
        .orderBy(desc(sql`count(*)`), desc(sql`max(${moiEntries.createdAt})`))
        .limit(8);

      return c.json({ names: rows.map((r) => r.guestName) });
    }
  }

  // Counter: scoped strictly to their assigned event, returning only guest names
  const rows = await db
    .select({
      guestName: moiEntries.guestName,
      freq: sql<number>`count(*)`,
      latest: sql<string>`max(${moiEntries.createdAt})`,
    })
    .from(moiEntries)
    .where(and(eventCondition, eq(moiEntries.status, 'valid'), like(moiEntries.guestName, pattern)))
    .groupBy(sql`lower(trim(${moiEntries.guestName}))`)
    .orderBy(desc(sql`count(*)`), desc(sql`max(${moiEntries.createdAt})`))
    .limit(8);

  return c.json({ names: rows.map((r) => r.guestName) });
});
