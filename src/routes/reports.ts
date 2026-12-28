import { Hono } from 'hono';
import { and, asc, desc, eq, gte, like, lte, or, sql } from 'drizzle-orm';
import * as XLSX from 'xlsx';
import { formatSerialNumber, paiseToRupees, rupeesToPaise, updateSettingsSchema } from '../shared/index.js';
import type { AppEnv } from '../types/env.js';
import {
  appSettings,
  auditLogs,
  counters,
  events,
  moiEntries,
  users,
} from '../db/schema.js';
import { requireAuth, requireRole, verifyEventAccess } from '../middleware/auth.js';
import { recordAuditLog } from '../services/audit.js';

export const reportRoutes = new Hono<AppEnv>();

reportRoutes.use('*', requireAuth);

reportRoutes.get('/admin/dashboard', requireRole('admin'), async (c) => {
  const db = c.get('db');

  const eventCounts = await db
    .select({
      totalEvents: sql<number>`count(*)`,
      activeEvents: sql<number>`coalesce(sum(case when ${events.status} = 'active' then 1 else 0 end), 0)`,
    })
    .from(events)
    .get();

  const entryStats = await db
    .select({
      totalPaise: sql<number>`coalesce(sum(case when ${moiEntries.status} = 'valid' then ${moiEntries.amountPaise} else 0 end), 0)`,
      totalEntries: sql<number>`coalesce(sum(case when ${moiEntries.status} = 'valid' then 1 else 0 end), 0)`,
    })
    .from(moiEntries)
    .get();

  const userCounts = await db
    .select({
      totalOrganisers: sql<number>`coalesce(sum(case when ${users.role} = 'organiser' then 1 else 0 end), 0)`,
      totalCounters: sql<number>`coalesce(sum(case when ${users.role} = 'counter' then 1 else 0 end), 0)`,
    })
    .from(users)
    .get();

  const activeCountersRow = await db
    .select({ count: sql<number>`count(*)` })
    .from(counters)
    .where(eq(counters.isActive, true))
    .get();

  const recentEntries = await db
    .select({
      id: moiEntries.id,
      eventId: moiEntries.eventId,
      eventName: events.eventName,
      serialNumber: moiEntries.serialNumber,
      guestName: moiEntries.guestName,
      address: moiEntries.address,
      amountPaise: moiEntries.amountPaise,
      counterName: counters.counterName,
      createdAt: moiEntries.createdAt,
    })
    .from(moiEntries)
    .innerJoin(events, eq(moiEntries.eventId, events.id))
    .leftJoin(counters, eq(moiEntries.counterId, counters.id))
    .where(eq(moiEntries.status, 'valid'))
    .orderBy(desc(moiEntries.createdAt))
    .limit(10);

  return c.json({
    summary: {
      totalEvents: Number(eventCounts?.totalEvents ?? 0),
      activeEvents: Number(eventCounts?.activeEvents ?? 0),
      totalPaise: Number(entryStats?.totalPaise ?? 0),
      totalEntries: Number(entryStats?.totalEntries ?? 0),
      totalOrganisers: Number(userCounts?.totalOrganisers ?? 0),
      totalCounters: Number(userCounts?.totalCounters ?? 0),
      activeCounters: Number(activeCountersRow?.count ?? 0),
    },
    recentEntries,
  });
});

reportRoutes.get('/events/:id/summary', async (c) => {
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

  const conditions = [eq(moiEntries.eventId, eventId), eq(moiEntries.status, 'valid')];
  if (user.role === 'counter' && access.counterId) {
    conditions.push(eq(moiEntries.counterId, access.counterId));
  }

  const stats = await db
    .select({
      totalEntries: sql<number>`count(*)`,
      totalPaise: sql<number>`coalesce(sum(${moiEntries.amountPaise}), 0)`,
      averagePaise: sql<number>`coalesce(avg(${moiEntries.amountPaise}), 0)`,
      highestPaise: sql<number>`coalesce(max(${moiEntries.amountPaise}), 0)`,
      brideSidePaise: sql<number>`coalesce(sum(case when ${moiEntries.side} = 'bride_side' then ${moiEntries.amountPaise} else 0 end), 0)`,
      groomSidePaise: sql<number>`coalesce(sum(case when ${moiEntries.side} = 'groom_side' then ${moiEntries.amountPaise} else 0 end), 0)`,
      bothSidePaise: sql<number>`coalesce(sum(case when ${moiEntries.side} = 'both' then ${moiEntries.amountPaise} else 0 end), 0)`,
    })
    .from(moiEntries)
    .where(and(...conditions))
    .get();

  const activeCountersRow = await db
    .select({ count: sql<number>`count(*)` })
    .from(counters)
    .where(and(eq(counters.eventId, eventId), eq(counters.isActive, true)))
    .get();

  return c.json({
    summary: {
      eventId: ev.id,
      eventName: ev.eventName,
      eventDate: ev.eventDate,
      totalEntries: Number(stats?.totalEntries ?? 0),
      totalPaise: Number(stats?.totalPaise ?? 0),
      averagePaise: Math.round(Number(stats?.averagePaise ?? 0)),
      highestPaise: Number(stats?.highestPaise ?? 0),
      brideSidePaise: Number(stats?.brideSidePaise ?? 0),
      groomSidePaise: Number(stats?.groomSidePaise ?? 0),
      bothSidePaise: Number(stats?.bothSidePaise ?? 0),
      activeCounters: Number(activeCountersRow?.count ?? 0),
    },
  });
});

reportRoutes.get('/events/:id/reports/counters', async (c) => {
  const eventId = c.req.param('id')!;
  const user = c.get('user')!;
  const db = c.get('db');

  if (user.role === 'counter') {
    return c.json({ error: 'Forbidden' }, 403);
  }
  const access = await verifyEventAccess(db, user, eventId);
  if (!access.allowed) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const rows = await db
    .select({
      counterId: counters.id,
      counterName: counters.counterName,
      operatorName: users.name,
      isActive: counters.isActive,
      entryCount: sql<number>`coalesce(sum(case when ${moiEntries.status} = 'valid' then 1 else 0 end), 0)`,
      totalPaise: sql<number>`coalesce(sum(case when ${moiEntries.status} = 'valid' then ${moiEntries.amountPaise} else 0 end), 0)`,
    })
    .from(counters)
    .innerJoin(users, eq(counters.userId, users.id))
    .leftJoin(moiEntries, eq(counters.id, moiEntries.counterId))
    .where(eq(counters.eventId, eventId))
    .groupBy(counters.id)
    .orderBy(asc(counters.counterName));

  return c.json({
    counters: rows.map((r) => ({
      ...r,
      entryCount: Number(r.entryCount ?? 0),
      totalPaise: Number(r.totalPaise ?? 0),
    })),
  });
});

reportRoutes.get('/events/:id/reports/sides', async (c) => {
  const eventId = c.req.param('id')!;
  const user = c.get('user')!;
  const db = c.get('db');

  if (user.role === 'counter') {
    return c.json({ error: 'Forbidden' }, 403);
  }
  const access = await verifyEventAccess(db, user, eventId);
  if (!access.allowed) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const rows = await db
    .select({
      side: moiEntries.side,
      entryCount: sql<number>`count(*)`,
      totalPaise: sql<number>`coalesce(sum(${moiEntries.amountPaise}), 0)`,
    })
    .from(moiEntries)
    .where(and(eq(moiEntries.eventId, eventId), eq(moiEntries.status, 'valid')))
    .groupBy(moiEntries.side);

  return c.json({
    sides: rows.map((r) => ({
      side: r.side ?? 'unspecified',
      entryCount: Number(r.entryCount ?? 0),
      totalPaise: Number(r.totalPaise ?? 0),
    })),
  });
});

reportRoutes.get('/events/:id/export', async (c) => {
  const eventId = c.req.param('id')!;
  const user = c.get('user')!;
  const db = c.get('db');

  if (user.role === 'counter') {
    return c.json({ error: 'Forbidden: counters cannot export event reports' }, 403);
  }
  const access = await verifyEventAccess(db, user, eventId);
  if (!access.allowed) {
    return c.json({ error: 'Forbidden' }, 403);
  }

  const ev = await db.select().from(events).where(eq(events.id, eventId)).get();
  if (!ev) {
    return c.json({ error: 'Event not found' }, 404);
  }

  const format = (c.req.query('format') ?? 'csv').toLowerCase();
  const q = (c.req.query('q') ?? '').trim();
  const counterIdFilter = c.req.query('counterId');
  const sideFilter = c.req.query('side');
  const statusFilter = c.req.query('status') || 'valid';
  const minAmount = c.req.query('minAmount');
  const maxAmount = c.req.query('maxAmount');
  const dateFrom = c.req.query('dateFrom');
  const dateTo = c.req.query('dateTo');

  const conditions = [eq(moiEntries.eventId, eventId)];
  if (counterIdFilter) conditions.push(eq(moiEntries.counterId, counterIdFilter));
  if (sideFilter && (sideFilter === 'bride_side' || sideFilter === 'groom_side' || sideFilter === 'both')) {
    conditions.push(eq(moiEntries.side, sideFilter));
  }
  if (statusFilter === 'valid' || statusFilter === 'voided') {
    conditions.push(eq(moiEntries.status, statusFilter));
  }
  if (minAmount && !Number.isNaN(Number(minAmount))) {
    conditions.push(gte(moiEntries.amountPaise, rupeesToPaise(Number(minAmount))));
  }
  if (maxAmount && !Number.isNaN(Number(maxAmount))) {
    conditions.push(lte(moiEntries.amountPaise, rupeesToPaise(Number(maxAmount))));
  }
  if (dateFrom) conditions.push(gte(moiEntries.createdAt, dateFrom));
  if (dateTo) conditions.push(lte(moiEntries.createdAt, `${dateTo}T23:59:59.999Z`));
  if (q) {
    const pattern = `%${q}%`;
    conditions.push(
      or(
        like(moiEntries.guestName, pattern),
        like(moiEntries.address, pattern),
        like(moiEntries.phoneNumber, pattern)
      )!
    );
  }

  const rows = await db
    .select({
      serialNumber: moiEntries.serialNumber,
      guestName: moiEntries.guestName,
      address: moiEntries.address,
      phoneNumber: moiEntries.phoneNumber,
      amountPaise: moiEntries.amountPaise,
      side: moiEntries.side,
      notes: moiEntries.notes,
      counterName: counters.counterName,
      status: moiEntries.status,
      voidReason: moiEntries.voidReason,
      createdAt: moiEntries.createdAt,
    })
    .from(moiEntries)
    .leftJoin(counters, eq(moiEntries.counterId, counters.id))
    .where(and(...conditions))
    .orderBy(asc(moiEntries.serialNumber));

  const exportRows = rows.map((r) => ({
    'Serial No': formatSerialNumber(r.serialNumber),
    'Guest Name': r.guestName,
    Address: r.address,
    'Phone Number': r.phoneNumber ?? '',
    'Amount (INR)': paiseToRupees(r.amountPaise),
    Side:
      r.side === 'bride_side'
        ? 'Bride Side'
        : r.side === 'groom_side'
          ? 'Groom Side'
          : r.side === 'both'
            ? 'Both'
            : '',
    Counter: r.counterName ?? '',
    Notes: r.notes ?? '',
    Status: r.status,
    'Void Reason': r.voidReason ?? '',
    'Entry Date': r.createdAt,
  }));

  const safeSlug = ev.eventName.replace(/[^a-zA-Z0-9]+/g, '-').toLowerCase();

  if (format === 'xlsx') {
    const worksheet = XLSX.utils.json_to_sheet(exportRows);
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(workbook, worksheet, 'Moi Entries');
    const buffer = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
    return new Response(buffer, {
      headers: {
        'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'Content-Disposition': `attachment; filename="${safeSlug}-moi-report.xlsx"`,
      },
    });
  }

  // Default CSV
  const worksheet = XLSX.utils.json_to_sheet(exportRows);
  const csv = XLSX.utils.sheet_to_csv(worksheet);
  return new Response(csv, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${safeSlug}-moi-report.csv"`,
    },
  });
});

reportRoutes.get('/audit-logs', requireRole('admin'), async (c) => {
  const db = c.get('db');
  const eventId = c.req.query('eventId');
  const limit = Math.min(200, Math.max(1, Number(c.req.query('limit') ?? 50)));

  const rows = await db
    .select({
      id: auditLogs.id,
      userId: auditLogs.userId,
      userName: users.name,
      eventId: auditLogs.eventId,
      eventName: events.eventName,
      action: auditLogs.action,
      entityType: auditLogs.entityType,
      entityId: auditLogs.entityId,
      previousValue: auditLogs.previousValue,
      newValue: auditLogs.newValue,
      createdAt: auditLogs.createdAt,
    })
    .from(auditLogs)
    .leftJoin(users, eq(auditLogs.userId, users.id))
    .leftJoin(events, eq(auditLogs.eventId, events.id))
    .where(eventId ? eq(auditLogs.eventId, eventId) : undefined)
    .orderBy(desc(auditLogs.createdAt))
    .limit(limit);

  return c.json({ logs: rows });
});

reportRoutes.get('/settings', requireRole('admin'), async (c) => {
  const db = c.get('db');
  const rows = await db.select().from(appSettings);
  const map: Record<string, string> = {};
  for (const r of rows) {
    map[r.key] = r.value;
  }
  return c.json({
    settings: {
      appName: map.appName ?? 'Moi Management',
      defaultCurrency: map.defaultCurrency ?? 'INR',
      allowCounterSelfEditDefault: map.allowCounterSelfEditDefault === 'true',
    },
  });
});

reportRoutes.put('/settings', requireRole('admin'), async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = updateSettingsSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid settings' }, 400);
  }

  const db = c.get('db');
  const entries: Array<[string, string]> = [];
  if (parsed.data.appName !== undefined) entries.push(['appName', parsed.data.appName]);
  if (parsed.data.defaultCurrency !== undefined) entries.push(['defaultCurrency', parsed.data.defaultCurrency]);
  if (parsed.data.allowCounterSelfEditDefault !== undefined) {
    entries.push(['allowCounterSelfEditDefault', String(parsed.data.allowCounterSelfEditDefault)]);
  }

  for (const [key, value] of entries) {
    const existing = await db.select().from(appSettings).where(eq(appSettings.key, key)).get();
    if (existing) {
      await db
        .update(appSettings)
        .set({ value, updatedAt: new Date().toISOString() })
        .where(eq(appSettings.key, key));
    } else {
      await db.insert(appSettings).values({ key, value });
    }
  }

  await recordAuditLog({
    db,
    userId: c.get('user')!.id,
    action: 'UPDATE_SETTINGS',
    entityType: 'app_settings',
    entityId: 'global',
    newValue: parsed.data,
  });

  return c.json({ ok: true });
});
