import { Hono } from 'hono';
import { and, asc, desc, eq, gte, like, lte, or, sql } from 'drizzle-orm';
import {
  createMoiEntrySchema,
  rupeesToPaise,
  updateMoiEntrySchema,
  voidMoiEntrySchema,
  type ConfigurableField,
  type FieldMode,
} from '../shared/index.js';
import type { AppEnv } from '../types/env.js';
import { counters, eventFieldSettings, events, moiEntries, users } from '../db/schema.js';
import { requireAuth, verifyEventAccess } from '../middleware/auth.js';
import { newId } from '../utils/crypto.js';
import { recordAuditLog } from '../services/audit.js';

export const entryRoutes = new Hono<AppEnv>();

entryRoutes.use('*', requireAuth);

async function getFieldSettingsMap(
  db: AppEnv['Variables']['db'],
  eventId: string
): Promise<Record<ConfigurableField, FieldMode>> {
  const rows = await db
    .select({
      fieldName: eventFieldSettings.fieldName,
      fieldMode: eventFieldSettings.fieldMode,
    })
    .from(eventFieldSettings)
    .where(eq(eventFieldSettings.eventId, eventId));

  const map: Record<ConfigurableField, FieldMode> = {
    guest_name: 'required',
    address: 'required',
    phone_number: 'optional',
    amount: 'required',
    side: 'hidden',
    notes: 'optional',
  };

  for (const r of rows) {
    map[r.fieldName] = r.fieldMode;
  }
  return map;
}

entryRoutes.get('/events/:id/entries/check-duplicate', async (c) => {
  const eventId = c.req.param('id')!;
  const user = c.get('user')!;
  const db = c.get('db');

  const access = await verifyEventAccess(db, user, eventId);
  if (!access.allowed) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const guestName = (c.req.query('guestName') ?? '').trim().toLowerCase();
  const address = (c.req.query('address') ?? '').trim().toLowerCase();
  const phoneNumber = (c.req.query('phoneNumber') ?? '').trim();

  if (!guestName) {
    return c.json({ hasDuplicate: false, matches: [] });
  }

  const matchConditions = [
    and(
      sql`lower(trim(${moiEntries.guestName})) = ${guestName}`,
      sql`lower(trim(${moiEntries.address})) = ${address}`
    ),
  ];

  if (phoneNumber.length >= 5) {
    matchConditions.push(eq(moiEntries.phoneNumber, phoneNumber));
  }

  const candidates = await db
    .select({
      id: moiEntries.id,
      serialNumber: moiEntries.serialNumber,
      counterId: moiEntries.counterId,
      counterName: counters.counterName,
      guestName: moiEntries.guestName,
      address: moiEntries.address,
      phoneNumber: moiEntries.phoneNumber,
      amountPaise: moiEntries.amountPaise,
      createdAt: moiEntries.createdAt,
    })
    .from(moiEntries)
    .leftJoin(counters, eq(moiEntries.counterId, counters.id))
    .where(
      and(
        eq(moiEntries.eventId, eventId),
        eq(moiEntries.status, 'valid'),
        or(...matchConditions)
      )
    )
    .limit(5);

  // Only show existing entry details if the user has permission to view them
  const visibleMatches =
    user.role === 'counter'
      ? candidates.filter((m) => m.counterId === access.counterId)
      : candidates;

  return c.json({
    hasDuplicate: candidates.length > 0,
    matches: visibleMatches,
  });
});

entryRoutes.get('/events/:id/entries', async (c) => {
  const eventId = c.req.param('id')!;
  const user = c.get('user')!;
  const db = c.get('db');

  const access = await verifyEventAccess(db, user, eventId);
  if (!access.allowed) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const page = Math.max(1, Number(c.req.query('page') ?? 1));
  const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 25)));
  const offset = (page - 1) * limit;

  const q = (c.req.query('q') ?? '').trim();
  const counterIdFilter = c.req.query('counterId');
  const sideFilter = c.req.query('side');
  const statusFilter = c.req.query('status');
  const minAmount = c.req.query('minAmount');
  const maxAmount = c.req.query('maxAmount');
  const dateFrom = c.req.query('dateFrom');
  const dateTo = c.req.query('dateTo');
  const sortBy = c.req.query('sortBy') ?? 'serialNumber';
  const sortDir = c.req.query('sortDir') === 'asc' ? 'asc' : 'desc';

  const conditions = [eq(moiEntries.eventId, eventId)];

  // Counter can only view their own entries
  if (user.role === 'counter' && access.counterId) {
    conditions.push(eq(moiEntries.counterId, access.counterId));
  } else if (counterIdFilter) {
    conditions.push(eq(moiEntries.counterId, counterIdFilter));
  }

  if (sideFilter && (sideFilter === 'bride_side' || sideFilter === 'groom_side' || sideFilter === 'both')) {
    conditions.push(eq(moiEntries.side, sideFilter));
  }

  if (statusFilter && (statusFilter === 'valid' || statusFilter === 'voided')) {
    conditions.push(eq(moiEntries.status, statusFilter));
  }

  if (minAmount && !Number.isNaN(Number(minAmount))) {
    conditions.push(gte(moiEntries.amountPaise, rupeesToPaise(Number(minAmount))));
  }
  if (maxAmount && !Number.isNaN(Number(maxAmount))) {
    conditions.push(lte(moiEntries.amountPaise, rupeesToPaise(Number(maxAmount))));
  }

  if (dateFrom) {
    conditions.push(gte(moiEntries.createdAt, dateFrom));
  }
  if (dateTo) {
    conditions.push(lte(moiEntries.createdAt, `${dateTo}T23:59:59.999Z`));
  }

  if (q) {
    const pattern = `%${q}%`;
    const serialNum = Number(q.replace('#', ''));
    const searchConds = [
      like(moiEntries.guestName, pattern),
      like(moiEntries.address, pattern),
      like(moiEntries.phoneNumber, pattern),
    ];
    if (!Number.isNaN(serialNum) && Number.isInteger(serialNum) && serialNum > 0) {
      searchConds.push(eq(moiEntries.serialNumber, serialNum));
    }
    conditions.push(or(...searchConds)!);
  }

  const whereClause = and(...conditions);

  const countRow = await db
    .select({ count: sql<number>`count(*)` })
    .from(moiEntries)
    .where(whereClause)
    .get();
  const total = Number(countRow?.count ?? 0);

  const orderColumn =
    sortBy === 'amountPaise'
      ? moiEntries.amountPaise
      : sortBy === 'guestName'
        ? moiEntries.guestName
        : sortBy === 'createdAt'
          ? moiEntries.createdAt
          : moiEntries.serialNumber;

  const rows = await db
    .select({
      id: moiEntries.id,
      eventId: moiEntries.eventId,
      serialNumber: moiEntries.serialNumber,
      counterId: moiEntries.counterId,
      counterName: counters.counterName,
      guestName: moiEntries.guestName,
      address: moiEntries.address,
      phoneNumber: moiEntries.phoneNumber,
      amountPaise: moiEntries.amountPaise,
      side: moiEntries.side,
      notes: moiEntries.notes,
      status: moiEntries.status,
      voidReason: moiEntries.voidReason,
      createdBy: moiEntries.createdBy,
      createdByName: users.name,
      createdAt: moiEntries.createdAt,
      updatedAt: moiEntries.updatedAt,
    })
    .from(moiEntries)
    .leftJoin(counters, eq(moiEntries.counterId, counters.id))
    .leftJoin(users, eq(moiEntries.createdBy, users.id))
    .where(whereClause)
    .orderBy(sortDir === 'asc' ? asc(orderColumn) : desc(orderColumn))
    .limit(limit)
    .offset(offset);

  return c.json({
    entries: rows,
    pagination: {
      page,
      limit,
      total,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    },
  });
});

entryRoutes.post('/events/:id/entries', async (c) => {
  const eventId = c.req.param('id')!;
  const user = c.get('user')!;
  const db = c.get('db');

  const access = await verifyEventAccess(db, user, eventId);
  if (!access.allowed) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const ev = await db.select().from(events).where(eq(events.id, eventId)).get();
  if (!ev) {
    return c.json({ error: 'Event not found' }, 404);
  }
  if (ev.status === 'completed' || ev.status === 'archived') {
    return c.json({ error: 'Cannot add entries to a closed or archived event' }, 400);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = createMoiEntrySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid entry payload' }, 400);
  }

  // Idempotency check
  const existingByKey = await db
    .select()
    .from(moiEntries)
    .where(
      and(
        eq(moiEntries.eventId, eventId),
        eq(moiEntries.idempotencyKey, parsed.data.idempotencyKey)
      )
    )
    .get();

  if (existingByKey) {
    return c.json({ entry: existingByKey, deduplicated: true }, 200);
  }

  // Validate dynamic field settings
  const fieldSettings = await getFieldSettingsMap(db, eventId);
  const address = parsed.data.address.trim();
  const phoneNumber = parsed.data.phoneNumber?.trim() || null;
  const side = fieldSettings.side === 'hidden' ? null : (parsed.data.side ?? null);
  const notes = fieldSettings.notes === 'hidden' ? null : (parsed.data.notes?.trim() || null);

  if (fieldSettings.address === 'required' && !address) {
    return c.json({ error: 'Address is required for this event' }, 400);
  }
  if (fieldSettings.phone_number === 'required' && !phoneNumber) {
    return c.json({ error: 'Phone number is required for this event' }, 400);
  }
  if (fieldSettings.side === 'required' && !side) {
    return c.json({ error: 'Bride / Groom side is required for this event' }, 400);
  }
  if (fieldSettings.notes === 'required' && !notes) {
    return c.json({ error: 'Notes are required for this event' }, 400);
  }

  // Determine counterId
  let resolvedCounterId: string | null = access.counterId ?? null;
  if (!resolvedCounterId && parsed.data.counterId) {
    const cRow = await db
      .select()
      .from(counters)
      .where(and(eq(counters.id, parsed.data.counterId), eq(counters.eventId, eventId)))
      .get();
    if (!cRow) {
      return c.json({ error: 'Invalid counter for this event' }, 400);
    }
    resolvedCounterId = cRow.id;
  }

  // Duplicate detection unless confirmed
  if (!parsed.data.confirmDuplicate) {
    const guestLower = parsed.data.guestName.trim().toLowerCase();
    const addrLower = address.toLowerCase();
    const dupConds = [
      and(
        sql`lower(trim(${moiEntries.guestName})) = ${guestLower}`,
        sql`lower(trim(${moiEntries.address})) = ${addrLower}`
      ),
    ];
    if (phoneNumber && phoneNumber.length >= 5) {
      dupConds.push(eq(moiEntries.phoneNumber, phoneNumber));
    }

    const duplicates = await db
      .select({
        id: moiEntries.id,
        serialNumber: moiEntries.serialNumber,
        counterId: moiEntries.counterId,
        guestName: moiEntries.guestName,
        address: moiEntries.address,
        phoneNumber: moiEntries.phoneNumber,
        amountPaise: moiEntries.amountPaise,
      })
      .from(moiEntries)
      .where(and(eq(moiEntries.eventId, eventId), eq(moiEntries.status, 'valid'), or(...dupConds)))
      .limit(3);

    if (duplicates.length > 0) {
      const visibleMatches =
        user.role === 'counter'
          ? duplicates.filter((m) => m.counterId === resolvedCounterId)
          : duplicates;
      return c.json(
        {
          code: 'POSSIBLE_DUPLICATE',
          error: 'An entry with this name and address already exists. Please verify before saving.',
          matches: visibleMatches,
        },
        409
      );
    }
  }

  const amountPaise = rupeesToPaise(parsed.data.amountRupees);
  const entryId = newId();

  // Atomic serial number allocation + insert inside a transaction
  const createdEntry = await db.transaction(async (tx) => {
    const updatedEvents = await tx
      .update(events)
      .set({
        nextSerialNumber: sql`${events.nextSerialNumber} + 1`,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(events.id, eventId))
      .returning({ allocatedSerial: sql<number>`${events.nextSerialNumber} - 1` });

    const serialNumber = Number(updatedEvents[0]?.allocatedSerial ?? 0);
    if (!serialNumber || serialNumber < 1) {
      throw new Error('Failed to allocate event serial number');
    }

    await tx.insert(moiEntries).values({
      id: entryId,
      eventId,
      serialNumber,
      counterId: resolvedCounterId,
      guestName: parsed.data.guestName.trim(),
      address: fieldSettings.address === 'hidden' ? '' : address,
      phoneNumber: fieldSettings.phone_number === 'hidden' ? null : phoneNumber,
      amountPaise,
      side,
      notes,
      status: 'valid',
      idempotencyKey: parsed.data.idempotencyKey,
      createdBy: user.id,
      updatedBy: user.id,
    });

    return tx.select().from(moiEntries).where(eq(moiEntries.id, entryId)).get();
  });

  await recordAuditLog({
    db,
    userId: user.id,
    eventId,
    action: 'CREATE_ENTRY',
    entityType: 'moi_entry',
    entityId: entryId,
    newValue: {
      serialNumber: createdEntry?.serialNumber,
      guestName: createdEntry?.guestName,
      amountPaise,
      counterId: resolvedCounterId,
    },
  });

  return c.json({ entry: createdEntry }, 201);
});

entryRoutes.get('/entries/:id', async (c) => {
  const entryId = c.req.param('id')!;
  const user = c.get('user')!;
  const db = c.get('db');

  const entry = await db
    .select({
      id: moiEntries.id,
      eventId: moiEntries.eventId,
      serialNumber: moiEntries.serialNumber,
      counterId: moiEntries.counterId,
      counterName: counters.counterName,
      guestName: moiEntries.guestName,
      address: moiEntries.address,
      phoneNumber: moiEntries.phoneNumber,
      amountPaise: moiEntries.amountPaise,
      side: moiEntries.side,
      notes: moiEntries.notes,
      status: moiEntries.status,
      voidReason: moiEntries.voidReason,
      createdBy: moiEntries.createdBy,
      createdAt: moiEntries.createdAt,
      updatedAt: moiEntries.updatedAt,
    })
    .from(moiEntries)
    .leftJoin(counters, eq(moiEntries.counterId, counters.id))
    .where(eq(moiEntries.id, entryId))
    .get();

  if (!entry) {
    return c.json({ error: 'Entry not found' }, 404);
  }

  const access = await verifyEventAccess(db, user, entry.eventId);
  if (!access.allowed) {
    return c.json({ error: 'Forbidden' }, 403);
  }
  if (user.role === 'counter' && entry.counterId !== access.counterId) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  return c.json({ entry });
});

entryRoutes.patch('/entries/:id', async (c) => {
  const entryId = c.req.param('id')!;
  const user = c.get('user')!;
  const db = c.get('db');

  const existing = await db.select().from(moiEntries).where(eq(moiEntries.id, entryId)).get();
  if (!existing) {
    return c.json({ error: 'Entry not found' }, 404);
  }

  const access = await verifyEventAccess(db, user, existing.eventId);
  if (!access.allowed) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  if (user.role === 'counter') {
    if (!user.canEditOwnEntries || existing.counterId !== access.counterId) {
      return c.json({ error: 'Forbidden: counter cannot edit this entry' }, 403);
    }
  }

  if (existing.status === 'voided') {
    return c.json({ error: 'Voided entries cannot be edited' }, 400);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = updateMoiEntrySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid update payload' }, 400);
  }

  const updates: Partial<typeof moiEntries.$inferInsert> = {
    updatedBy: user.id,
    updatedAt: new Date().toISOString(),
  };

  if (parsed.data.guestName !== undefined) updates.guestName = parsed.data.guestName.trim();
  if (parsed.data.address !== undefined) updates.address = parsed.data.address.trim();
  if (parsed.data.phoneNumber !== undefined) updates.phoneNumber = parsed.data.phoneNumber?.trim() || null;
  if (parsed.data.amountRupees !== undefined) updates.amountPaise = rupeesToPaise(parsed.data.amountRupees);
  if (parsed.data.side !== undefined) updates.side = parsed.data.side;
  if (parsed.data.notes !== undefined) updates.notes = parsed.data.notes?.trim() || null;

  await db.update(moiEntries).set(updates).where(eq(moiEntries.id, entryId));

  await recordAuditLog({
    db,
    userId: user.id,
    eventId: existing.eventId,
    action: 'EDIT_ENTRY',
    entityType: 'moi_entry',
    entityId: entryId,
    previousValue: {
      guestName: existing.guestName,
      address: existing.address,
      phoneNumber: existing.phoneNumber,
      amountPaise: existing.amountPaise,
      side: existing.side,
      notes: existing.notes,
    },
    newValue: {
      guestName: updates.guestName ?? existing.guestName,
      address: updates.address ?? existing.address,
      phoneNumber: updates.phoneNumber !== undefined ? updates.phoneNumber : existing.phoneNumber,
      amountPaise: updates.amountPaise ?? existing.amountPaise,
      side: updates.side !== undefined ? updates.side : existing.side,
      notes: updates.notes !== undefined ? updates.notes : existing.notes,
    },
  });

  const updated = await db.select().from(moiEntries).where(eq(moiEntries.id, entryId)).get();
  return c.json({ entry: updated });
});

entryRoutes.post('/entries/:id/void', async (c) => {
  const entryId = c.req.param('id')!;
  const user = c.get('user')!;
  const db = c.get('db');

  if (user.role === 'counter') {
    return c.json({ error: 'Forbidden: counters cannot void entries' }, 403);
  }

  const existing = await db.select().from(moiEntries).where(eq(moiEntries.id, entryId)).get();
  if (!existing) {
    return c.json({ error: 'Entry not found' }, 404);
  }

  const access = await verifyEventAccess(db, user, existing.eventId);
  if (!access.allowed) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  if (existing.status === 'voided') {
    return c.json({ error: 'Entry is already voided' }, 400);
  }

  const body = await c.req.json().catch(() => null);
  const parsed = voidMoiEntrySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Void reason is required' }, 400);
  }

  await db
    .update(moiEntries)
    .set({
      status: 'voided',
      voidReason: parsed.data.voidReason.trim(),
      updatedBy: user.id,
      updatedAt: new Date().toISOString(),
    })
    .where(eq(moiEntries.id, entryId));

  await recordAuditLog({
    db,
    userId: user.id,
    eventId: existing.eventId,
    action: 'VOID_ENTRY',
    entityType: 'moi_entry',
    entityId: entryId,
    previousValue: { status: 'valid', amountPaise: existing.amountPaise },
    newValue: { status: 'voided', voidReason: parsed.data.voidReason.trim() },
  });

  const updated = await db.select().from(moiEntries).where(eq(moiEntries.id, entryId)).get();
  return c.json({ entry: updated });
});
