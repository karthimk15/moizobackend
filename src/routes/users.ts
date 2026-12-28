import { Hono } from 'hono';
import { desc, eq } from 'drizzle-orm';
import { createUserSchema, updateUserSchema } from '../shared/index.js';
import type { AppEnv } from '../types/env.js';
import { users } from '../db/schema.js';
import { requireRole } from '../middleware/auth.js';
import { hashPassword, newId } from '../utils/crypto.js';
import { recordAuditLog } from '../services/audit.js';

export const userRoutes = new Hono<AppEnv>();

userRoutes.use('*', requireRole('admin'));

userRoutes.get('/', async (c) => {
  const roleFilter = c.req.query('role');
  const db = c.get('db');

  const rows = roleFilter && (roleFilter === 'organiser' || roleFilter === 'counter' || roleFilter === 'admin')
    ? await db
        .select({
          id: users.id,
          name: users.name,
          username: users.username,
          email: users.email,
          phoneNumber: users.phoneNumber,
          role: users.role,
          isActive: users.isActive,
          canManageCounters: users.canManageCounters,
          canCloseEvents: users.canCloseEvents,
          canEditOwnEntries: users.canEditOwnEntries,
          createdAt: users.createdAt,
          updatedAt: users.updatedAt,
        })
        .from(users)
        .where(eq(users.role, roleFilter))
        .orderBy(desc(users.createdAt))
    : await db
        .select({
          id: users.id,
          name: users.name,
          username: users.username,
          email: users.email,
          phoneNumber: users.phoneNumber,
          role: users.role,
          isActive: users.isActive,
          canManageCounters: users.canManageCounters,
          canCloseEvents: users.canCloseEvents,
          canEditOwnEntries: users.canEditOwnEntries,
          createdAt: users.createdAt,
          updatedAt: users.updatedAt,
        })
        .from(users)
        .orderBy(desc(users.createdAt));

  return c.json({ users: rows });
});

userRoutes.post('/', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createUserSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid user payload' }, 400);
  }

  const db = c.get('db');
  const existing = await db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.username, parsed.data.username))
    .get();

  if (existing) {
    return c.json({ error: 'Username already exists' }, 409);
  }

  const id = newId();
  const passwordHash = await hashPassword(parsed.data.password);

  await db.insert(users).values({
    id,
    name: parsed.data.name,
    username: parsed.data.username,
    phoneNumber: parsed.data.phoneNumber ?? null,
    passwordHash,
    role: parsed.data.role,
    isActive: parsed.data.isActive,
    canManageCounters: parsed.data.canManageCounters,
    canCloseEvents: parsed.data.canCloseEvents,
    canEditOwnEntries: parsed.data.canEditOwnEntries,
  });

  const actor = c.get('user')!;
  await recordAuditLog({
    db,
    userId: actor.id,
    action: 'CREATE_USER',
    entityType: 'user',
    entityId: id,
    newValue: {
      name: parsed.data.name,
      username: parsed.data.username,
      role: parsed.data.role,
      isActive: parsed.data.isActive,
    },
  });

  const created = await db
    .select({
      id: users.id,
      name: users.name,
      username: users.username,
      phoneNumber: users.phoneNumber,
      role: users.role,
      isActive: users.isActive,
      canManageCounters: users.canManageCounters,
      canCloseEvents: users.canCloseEvents,
      canEditOwnEntries: users.canEditOwnEntries,
      createdAt: users.createdAt,
    })
    .from(users)
    .where(eq(users.id, id))
    .get();

  return c.json({ user: created }, 201);
});

userRoutes.patch('/:id', async (c) => {
  const id = c.req.param('id')!;
  const body = await c.req.json().catch(() => null);
  const parsed = updateUserSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid update payload' }, 400);
  }

  const db = c.get('db');
  const existing = await db.select().from(users).where(eq(users.id, id)).get();
  if (!existing) {
    return c.json({ error: 'User not found' }, 404);
  }

  const updates: Partial<typeof users.$inferInsert> = {
    updatedAt: new Date().toISOString(),
  };

  if (parsed.data.name !== undefined) updates.name = parsed.data.name;
  if (parsed.data.phoneNumber !== undefined) updates.phoneNumber = parsed.data.phoneNumber;
  if (parsed.data.isActive !== undefined) updates.isActive = parsed.data.isActive;
  if (parsed.data.canManageCounters !== undefined) updates.canManageCounters = parsed.data.canManageCounters;
  if (parsed.data.canCloseEvents !== undefined) updates.canCloseEvents = parsed.data.canCloseEvents;
  if (parsed.data.canEditOwnEntries !== undefined) updates.canEditOwnEntries = parsed.data.canEditOwnEntries;
  if (parsed.data.password !== undefined) {
    updates.passwordHash = await hashPassword(parsed.data.password);
  }

  await db.update(users).set(updates).where(eq(users.id, id));

  const actor = c.get('user')!;
  await recordAuditLog({
    db,
    userId: actor.id,
    action: parsed.data.password ? 'UPDATE_USER_PASSWORD_RESET' : 'UPDATE_USER',
    entityType: 'user',
    entityId: id,
    previousValue: {
      name: existing.name,
      isActive: existing.isActive,
      canManageCounters: existing.canManageCounters,
      canCloseEvents: existing.canCloseEvents,
      canEditOwnEntries: existing.canEditOwnEntries,
    },
    newValue: {
      name: updates.name ?? existing.name,
      isActive: updates.isActive ?? existing.isActive,
      canManageCounters: updates.canManageCounters ?? existing.canManageCounters,
      canCloseEvents: updates.canCloseEvents ?? existing.canCloseEvents,
      canEditOwnEntries: updates.canEditOwnEntries ?? existing.canEditOwnEntries,
    },
  });

  const updated = await db
    .select({
      id: users.id,
      name: users.name,
      username: users.username,
      phoneNumber: users.phoneNumber,
      role: users.role,
      isActive: users.isActive,
      canManageCounters: users.canManageCounters,
      canCloseEvents: users.canCloseEvents,
      canEditOwnEntries: users.canEditOwnEntries,
      updatedAt: users.updatedAt,
    })
    .from(users)
    .where(eq(users.id, id))
    .get();

  return c.json({ user: updated });
});
