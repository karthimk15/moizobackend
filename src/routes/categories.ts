import { Hono } from 'hono';
import { asc, eq } from 'drizzle-orm';
import { createCategorySchema, updateCategorySchema } from '../shared/index.js';
import type { AppEnv } from '../types/env.js';
import { eventCategories } from '../db/schema.js';
import { requireAuth, requireRole } from '../middleware/auth.js';
import { newId } from '../utils/crypto.js';
import { recordAuditLog } from '../services/audit.js';

export const categoryRoutes = new Hono<AppEnv>();

categoryRoutes.get('/', requireAuth, async (c) => {
  const db = c.get('db');
  const rows = await db
    .select()
    .from(eventCategories)
    .orderBy(asc(eventCategories.categoryName));
  return c.json({ categories: rows });
});

categoryRoutes.post('/', requireRole('admin'), async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = createCategorySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid category' }, 400);
  }

  const db = c.get('db');
  const existing = await db
    .select()
    .from(eventCategories)
    .where(eq(eventCategories.categoryName, parsed.data.categoryName))
    .get();

  if (existing) {
    return c.json({ error: 'Category already exists' }, 409);
  }

  const id = newId();
  await db.insert(eventCategories).values({
    id,
    categoryName: parsed.data.categoryName,
    isActive: parsed.data.isActive,
  });

  await recordAuditLog({
    db,
    userId: c.get('user')!.id,
    action: 'CREATE_CATEGORY',
    entityType: 'event_category',
    entityId: id,
    newValue: parsed.data,
  });

  const created = await db.select().from(eventCategories).where(eq(eventCategories.id, id)).get();
  return c.json({ category: created }, 201);
});

categoryRoutes.patch('/:id', requireRole('admin'), async (c) => {
  const id = c.req.param('id')!;
  const body = await c.req.json().catch(() => null);
  const parsed = updateCategorySchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid update' }, 400);
  }

  const db = c.get('db');
  const existing = await db.select().from(eventCategories).where(eq(eventCategories.id, id)).get();
  if (!existing) {
    return c.json({ error: 'Category not found' }, 404);
  }

  await db
    .update(eventCategories)
    .set({
      categoryName: parsed.data.categoryName ?? existing.categoryName,
      isActive: parsed.data.isActive ?? existing.isActive,
    })
    .where(eq(eventCategories.id, id));

  const updated = await db.select().from(eventCategories).where(eq(eventCategories.id, id)).get();
  return c.json({ category: updated });
});
