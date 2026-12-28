import { Hono } from 'hono';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import {
  createEventSchema,
  eventAssignmentsSchema,
  updateEventFieldSettingsSchema,
  updateEventSchema,
  type ConfigurableField,
  type FieldMode,
} from '../shared/index.js';
import type { AppEnv } from '../types/env.js';
import {
  counters,
  eventCategories,
  eventFieldSettings,
  events,
  eventUserAssignments,
  moiEntries,
  users,
} from '../db/schema.js';
import { requireAuth, requireRole, verifyEventAccess } from '../middleware/auth.js';
import { newId } from '../utils/crypto.js';
import { recordAuditLog } from '../services/audit.js';

function getDefaultFieldSettings(categoryName: string): Array<{ fieldName: ConfigurableField; fieldMode: FieldMode }> {
  const isMarriageOrEngagement =
    categoryName.toLowerCase() === 'marriage' || categoryName.toLowerCase() === 'engagement';
  return [
    { fieldName: 'guest_name', fieldMode: 'required' },
    { fieldName: 'address', fieldMode: 'required' },
    { fieldName: 'phone_number', fieldMode: 'optional' },
    { fieldName: 'amount', fieldMode: 'required' },
    { fieldName: 'side', fieldMode: isMarriageOrEngagement ? 'required' : 'hidden' },
    { fieldName: 'notes', fieldMode: 'optional' },
  ];
}

export const eventRoutes = new Hono<AppEnv>();

eventRoutes.use('*', requireAuth);

eventRoutes.get('/', async (c) => {
  const user = c.get('user')!;
  const db = c.get('db');
  const statusFilter = c.req.query('status');

  let allowedEventIds: string[] | null = null;
  if (user.role === 'organiser') {
    const assignments = await db
      .select({ eventId: eventUserAssignments.eventId })
      .from(eventUserAssignments)
      .where(eq(eventUserAssignments.userId, user.id));
    allowedEventIds = assignments.map((a) => a.eventId);
    if (allowedEventIds.length === 0) {
      return c.json({ events: [] });
    }
  } else if (user.role === 'counter') {
    if (!user.assignedEventId) {
      return c.json({ events: [] });
    }
    allowedEventIds = [user.assignedEventId];
  }

  const conditions = [];
  if (allowedEventIds !== null) {
    conditions.push(inArray(events.id, allowedEventIds));
  }
  if (
    statusFilter &&
    (statusFilter === 'upcoming' ||
      statusFilter === 'active' ||
      statusFilter === 'completed' ||
      statusFilter === 'archived')
  ) {
    conditions.push(eq(events.status, statusFilter));
  }

  const rows = await db
    .select({
      id: events.id,
      eventName: events.eventName,
      categoryId: events.categoryId,
      categoryName: eventCategories.categoryName,
      eventDate: events.eventDate,
      venue: events.venue,
      brideName: events.brideName,
      groomName: events.groomName,
      description: events.description,
      status: events.status,
      nextSerialNumber: events.nextSerialNumber,
      createdAt: events.createdAt,
      updatedAt: events.updatedAt,
    })
    .from(events)
    .innerJoin(eventCategories, eq(events.categoryId, eventCategories.id))
    .where(conditions.length > 0 ? and(...conditions) : undefined)
    .orderBy(desc(events.eventDate), desc(events.createdAt));

  // Attach collection totals & counter counts per event
  const enriched = await Promise.all(
    rows.map(async (ev) => {
      const stats = await db
        .select({
          totalPaise: sql<number>`coalesce(sum(case when ${moiEntries.status} = 'valid' then ${moiEntries.amountPaise} else 0 end), 0)`,
          entryCount: sql<number>`coalesce(sum(case when ${moiEntries.status} = 'valid' then 1 else 0 end), 0)`,
        })
        .from(moiEntries)
        .where(eq(moiEntries.eventId, ev.id))
        .get();

      const counterCountRow = await db
        .select({ count: sql<number>`count(*)` })
        .from(counters)
        .where(and(eq(counters.eventId, ev.id), eq(counters.isActive, true)))
        .get();

      return {
        ...ev,
        totalPaise: Number(stats?.totalPaise ?? 0),
        entryCount: Number(stats?.entryCount ?? 0),
        activeCounters: Number(counterCountRow?.count ?? 0),
      };
    })
  );

  return c.json({ events: enriched });
});

eventRoutes.post('/', requireRole('admin'), async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createEventSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid event payload' }, 400);
  }

  const db = c.get('db');
  const category = await db
    .select()
    .from(eventCategories)
    .where(eq(eventCategories.id, parsed.data.categoryId))
    .get();
  if (!category) {
    return c.json({ error: 'Selected event category does not exist' }, 400);
  }

  const eventId = newId();
  const actor = c.get('user')!;

  await db.insert(events).values({
    id: eventId,
    eventName: parsed.data.eventName,
    categoryId: parsed.data.categoryId,
    eventDate: parsed.data.eventDate,
    venue: parsed.data.venue,
    brideName: parsed.data.brideName ?? null,
    groomName: parsed.data.groomName ?? null,
    description: parsed.data.description ?? null,
    status: parsed.data.status,
    createdBy: actor.id,
    nextSerialNumber: 1,
  });

  // Field settings
  const baseDefaults = getDefaultFieldSettings(category.categoryName);
  const customMap = new Map(
    (parsed.data.fieldSettings ?? []).map((s) => [s.fieldName, s.fieldMode])
  );
  const finalSettings = baseDefaults.map((def) => {
    let mode = customMap.get(def.fieldName) ?? def.fieldMode;
    if (def.fieldName === 'guest_name' || def.fieldName === 'amount') {
      mode = 'required';
    }
    return {
      id: newId(),
      eventId,
      fieldName: def.fieldName,
      fieldMode: mode,
    };
  });
  await db.insert(eventFieldSettings).values(finalSettings);

  // Assign organisers
  if (parsed.data.organiserIds.length > 0) {
    const uniqueOrgIds = Array.from(new Set(parsed.data.organiserIds));
    await db.insert(eventUserAssignments).values(
      uniqueOrgIds.map((uid) => ({
        id: newId(),
        eventId,
        userId: uid,
        assignmentRole: 'organiser' as const,
      }))
    );
  }

  await recordAuditLog({
    db,
    userId: actor.id,
    eventId,
    action: 'CREATE_EVENT',
    entityType: 'event',
    entityId: eventId,
    newValue: { eventName: parsed.data.eventName, status: parsed.data.status },
  });

  const created = await db.select().from(events).where(eq(events.id, eventId)).get();
  return c.json({ event: created }, 201);
});

eventRoutes.get('/:id', async (c) => {
  const eventId = c.req.param('id')!;
  const user = c.get('user')!;
  const db = c.get('db');

  const access = await verifyEventAccess(db, user, eventId);
  if (!access.allowed) {
    return c.json({ error: 'Forbidden: no access to this event' }, 403);
  }

  const ev = await db
    .select({
      id: events.id,
      eventName: events.eventName,
      categoryId: events.categoryId,
      categoryName: eventCategories.categoryName,
      eventDate: events.eventDate,
      venue: events.venue,
      brideName: events.brideName,
      groomName: events.groomName,
      description: events.description,
      status: events.status,
      nextSerialNumber: events.nextSerialNumber,
      createdAt: events.createdAt,
      updatedAt: events.updatedAt,
    })
    .from(events)
    .innerJoin(eventCategories, eq(events.categoryId, eventCategories.id))
    .where(eq(events.id, eventId))
    .get();

  if (!ev) {
    return c.json({ error: 'Event not found' }, 404);
  }

  const fieldSettings = await db
    .select({
      fieldName: eventFieldSettings.fieldName,
      fieldMode: eventFieldSettings.fieldMode,
    })
    .from(eventFieldSettings)
    .where(eq(eventFieldSettings.eventId, eventId));

  const organisers = await db
    .select({
      id: users.id,
      name: users.name,
      username: users.username,
      phoneNumber: users.phoneNumber,
    })
    .from(eventUserAssignments)
    .innerJoin(users, eq(eventUserAssignments.userId, users.id))
    .where(
      and(
        eq(eventUserAssignments.eventId, eventId),
        eq(eventUserAssignments.assignmentRole, 'organiser')
      )
    );

  return c.json({
    event: ev,
    fieldSettings,
    organisers,
  });
});

eventRoutes.patch('/:id', async (c) => {
  const eventId = c.req.param('id')!;
  const user = c.get('user')!;
  const db = c.get('db');

  const body = await c.req.json().catch(() => null);
  const parsed = updateEventSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid update payload' }, 400);
  }

  const existing = await db.select().from(events).where(eq(events.id, eventId)).get();
  if (!existing) {
    return c.json({ error: 'Event not found' }, 404);
  }

  if (user.role === 'counter') {
    return c.json({ error: 'Forbidden' }, 403);
  }

  if (user.role === 'organiser') {
    const access = await verifyEventAccess(db, user, eventId);
    if (!access.allowed || !user.canCloseEvents) {
      return c.json({ error: 'Forbidden: insufficient permissions to update event' }, 403);
    }
    const keys = Object.keys(parsed.data);
    if (keys.some((k) => k !== 'status') || parsed.data.status !== 'completed') {
      return c.json({ error: 'Organisers may only close an event (status: completed)' }, 403);
    }
  }

  const updates: Partial<typeof events.$inferInsert> = {
    updatedAt: new Date().toISOString(),
  };
  if (parsed.data.eventName !== undefined) updates.eventName = parsed.data.eventName;
  if (parsed.data.categoryId !== undefined) updates.categoryId = parsed.data.categoryId;
  if (parsed.data.eventDate !== undefined) updates.eventDate = parsed.data.eventDate;
  if (parsed.data.venue !== undefined) updates.venue = parsed.data.venue;
  if (parsed.data.brideName !== undefined) updates.brideName = parsed.data.brideName;
  if (parsed.data.groomName !== undefined) updates.groomName = parsed.data.groomName;
  if (parsed.data.description !== undefined) updates.description = parsed.data.description;
  if (parsed.data.status !== undefined) updates.status = parsed.data.status;

  await db.update(events).set(updates).where(eq(events.id, eventId));

  await recordAuditLog({
    db,
    userId: user.id,
    eventId,
    action: 'UPDATE_EVENT',
    entityType: 'event',
    entityId: eventId,
    previousValue: { eventName: existing.eventName, status: existing.status },
    newValue: parsed.data,
  });

  const updated = await db.select().from(events).where(eq(events.id, eventId)).get();
  return c.json({ event: updated });
});

eventRoutes.post('/:id/assignments', requireRole('admin'), async (c) => {
  const eventId = c.req.param('id')!;
  const body = await c.req.json().catch(() => null);
  const parsed = eventAssignmentsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid assignments' }, 400);
  }

  const db = c.get('db');
  const ev = await db.select().from(events).where(eq(events.id, eventId)).get();
  if (!ev) {
    return c.json({ error: 'Event not found' }, 404);
  }

  await db
    .delete(eventUserAssignments)
    .where(
      and(
        eq(eventUserAssignments.eventId, eventId),
        eq(eventUserAssignments.assignmentRole, 'organiser')
      )
    );

  const uniqueIds = Array.from(new Set(parsed.data.organiserIds));
  if (uniqueIds.length > 0) {
    await db.insert(eventUserAssignments).values(
      uniqueIds.map((uid) => ({
        id: newId(),
        eventId,
        userId: uid,
        assignmentRole: 'organiser' as const,
      }))
    );
  }

  await recordAuditLog({
    db,
    userId: c.get('user')!.id,
    eventId,
    action: 'UPDATE_EVENT_ASSIGNMENTS',
    entityType: 'event',
    entityId: eventId,
    newValue: { organiserIds: uniqueIds },
  });

  return c.json({ ok: true, organiserIds: uniqueIds });
});

eventRoutes.get('/:id/field-settings', async (c) => {
  const eventId = c.req.param('id')!;
  const user = c.get('user')!;
  const db = c.get('db');

  const access = await verifyEventAccess(db, user, eventId);
  if (!access.allowed) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const settings = await db
    .select({
      fieldName: eventFieldSettings.fieldName,
      fieldMode: eventFieldSettings.fieldMode,
    })
    .from(eventFieldSettings)
    .where(eq(eventFieldSettings.eventId, eventId));

  return c.json({ settings });
});

eventRoutes.put('/:id/field-settings', requireRole('admin'), async (c) => {
  const eventId = c.req.param('id')!;
  const body = await c.req.json().catch(() => null);
  const parsed = updateEventFieldSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid field settings' }, 400);
  }

  const db = c.get('db');
  const ev = await db.select().from(events).where(eq(events.id, eventId)).get();
  if (!ev) {
    return c.json({ error: 'Event not found' }, 404);
  }

  for (const item of parsed.data.settings) {
    const mode: FieldMode =
      item.fieldName === 'guest_name' || item.fieldName === 'amount' ? 'required' : item.fieldMode;
    const existing = await db
      .select()
      .from(eventFieldSettings)
      .where(
        and(
          eq(eventFieldSettings.eventId, eventId),
          eq(eventFieldSettings.fieldName, item.fieldName)
        )
      )
      .get();

    if (existing) {
      await db
        .update(eventFieldSettings)
        .set({ fieldMode: mode })
        .where(eq(eventFieldSettings.id, existing.id));
    } else {
      await db.insert(eventFieldSettings).values({
        id: newId(),
        eventId,
        fieldName: item.fieldName,
        fieldMode: mode,
      });
    }
  }

  await recordAuditLog({
    db,
    userId: c.get('user')!.id,
    eventId,
    action: 'UPDATE_FIELD_SETTINGS',
    entityType: 'event_field_settings',
    entityId: eventId,
    newValue: parsed.data.settings,
  });

  const updated = await db
    .select({
      fieldName: eventFieldSettings.fieldName,
      fieldMode: eventFieldSettings.fieldMode,
    })
    .from(eventFieldSettings)
    .where(eq(eventFieldSettings.eventId, eventId));

  return c.json({ settings: updated });
});
