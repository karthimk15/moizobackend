import { eq } from 'drizzle-orm';
import type { Database } from '../db/client.js';
import { rateLimits } from '../db/schema.js';

export async function checkRateLimit(
  db: Database,
  key: string,
  maxRequests: number,
  windowMs: number
): Promise<{ allowed: boolean; retryAfterSeconds: number }> {
  const now = Date.now();
  const existing = await db.select().from(rateLimits).where(eq(rateLimits.key, key)).get();

  if (!existing) {
    await db.insert(rateLimits).values({
      key,
      count: 1,
      windowStart: new Date(now).toISOString(),
    });
    return { allowed: true, retryAfterSeconds: 0 };
  }

  const windowStartMs = new Date(existing.windowStart).getTime();
  if (Number.isNaN(windowStartMs) || now - windowStartMs >= windowMs) {
    await db
      .update(rateLimits)
      .set({ count: 1, windowStart: new Date(now).toISOString() })
      .where(eq(rateLimits.key, key));
    return { allowed: true, retryAfterSeconds: 0 };
  }

  if (existing.count >= maxRequests) {
    const retryAfterSeconds = Math.max(1, Math.ceil((windowStartMs + windowMs - now) / 1000));
    return { allowed: false, retryAfterSeconds };
  }

  await db
    .update(rateLimits)
    .set({ count: existing.count + 1 })
    .where(eq(rateLimits.key, key));

  return { allowed: true, retryAfterSeconds: 0 };
}
