import { Hono } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import { and, desc, eq, isNull } from 'drizzle-orm';
import { loginSchema, requestAdminOtpSchema, verifyAdminOtpSchema } from '../shared/index.js';
import type { AppEnv } from '../types/env.js';
import { otpRequests, sessions, users } from '../db/schema.js';
import {
  constantTimeEqual,
  generateRandomToken,
  generateSixDigitOtp,
  hmacSha256Hex,
  newId,
  verifyPassword,
} from '../utils/crypto.js';
import { sendOtpEmail } from '../services/email.js';
import { checkRateLimit } from '../services/rateLimit.js';
import { buildAuthUser, requireAuth, SESSION_COOKIE_NAME } from '../middleware/auth.js';
import { recordAuditLog } from '../services/audit.js';

const OTP_TTL_MS = 5 * 60 * 1000; // 5 minutes
const OTP_RESEND_COOLDOWN_MS = 45 * 1000; // 45 seconds
const OTP_MAX_ATTEMPTS = 5;
const SESSION_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function getAuthorisedAdminEmails(envAdminEmail?: string): string[] {
  const raw = envAdminEmail || 'karthikeyanmksk@gmail.com';
  return raw
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean);
}

function getCookieOptions(c: { env: AppEnv['Bindings']; req: { url: string } }) {
  const isHttps = c.req.url.startsWith('https://') || c.env.ENVIRONMENT === 'production';
  return {
    httpOnly: true,
    secure: isHttps,
    sameSite: (isHttps ? 'None' : 'Lax') as 'None' | 'Lax',
    path: '/',
    maxAge: Math.floor(SESSION_TTL_MS / 1000),
  };
}

export const authRoutes = new Hono<AppEnv>();

authRoutes.post('/admin/request-otp', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = requestAdminOtpSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid email' }, 400);
  }

  const email = parsed.data.email.toLowerCase();
  const authorisedEmails = getAuthorisedAdminEmails(c.env.ADMIN_EMAIL);

  if (!authorisedEmails.includes(email)) {
    return c.json({ error: 'This email is not authorised for admin login' }, 403);
  }

  const db = c.get('db');
  const rate = await checkRateLimit(db, `otp-req:${email}`, 5, 10 * 60 * 1000);
  if (!rate.allowed) {
    return c.json(
      { error: `Too many OTP requests. Try again in ${rate.retryAfterSeconds} seconds.` },
      429
    );
  }

  // Enforce resend cooldown
  const latestOtp = await db
    .select()
    .from(otpRequests)
    .where(and(eq(otpRequests.email, email), isNull(otpRequests.usedAt)))
    .orderBy(desc(otpRequests.createdAt))
    .limit(1)
    .get();

  if (latestOtp) {
    const elapsed = Date.now() - new Date(latestOtp.createdAt).getTime();
    if (elapsed < OTP_RESEND_COOLDOWN_MS) {
      const waitSec = Math.ceil((OTP_RESEND_COOLDOWN_MS - elapsed) / 1000);
      return c.json({ error: `Please wait ${waitSec} seconds before requesting a new OTP.` }, 429);
    }
  }

  // Ensure admin user exists and is active
  let adminUser = await db.select().from(users).where(eq(users.email, email)).get();
  if (!adminUser) {
    const adminId = newId();
    await db.insert(users).values({
      id: adminId,
      name: 'System Admin',
      email,
      role: 'admin',
      isActive: true,
      canManageCounters: true,
      canCloseEvents: true,
      canEditOwnEntries: true,
    });
    adminUser = await db.select().from(users).where(eq(users.id, adminId)).get();
  }

  if (!adminUser || !adminUser.isActive) {
    return c.json({ error: 'Admin account is inactive' }, 403);
  }

  const otp = generateSixDigitOtp();
  const otpSecret = c.env.OTP_SECRET || 'dev-otp-secret';
  const otpHash = await hmacSha256Hex(otpSecret, `${email}:${otp}`);
  const expiresAt = new Date(Date.now() + OTP_TTL_MS).toISOString();

  await db.insert(otpRequests).values({
    id: newId(),
    email,
    otpHash,
    expiresAt,
    attemptCount: 0,
  });

  try {
    await sendOtpEmail(c.env, email, otp);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'Failed to send OTP email';
    return c.json({ error: msg }, 502);
  }

  return c.json({
    message: 'A 6-digit verification code has been sent to the registered admin email.',
    cooldownSeconds: Math.floor(OTP_RESEND_COOLDOWN_MS / 1000),
  });
});

authRoutes.post('/admin/verify-otp', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = verifyAdminOtpSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid OTP payload' }, 400);
  }

  const email = parsed.data.email.toLowerCase();
  const otp = parsed.data.otp;
  const authorisedEmails = getAuthorisedAdminEmails(c.env.ADMIN_EMAIL);

  if (!authorisedEmails.includes(email)) {
    return c.json({ error: 'Unauthorised admin email' }, 403);
  }

  const db = c.get('db');
  const otpRecord = await db
    .select()
    .from(otpRequests)
    .where(and(eq(otpRequests.email, email), isNull(otpRequests.usedAt)))
    .orderBy(desc(otpRequests.createdAt))
    .limit(1)
    .get();

  if (!otpRecord) {
    return c.json({ error: 'No active OTP found. Please request a new code.' }, 400);
  }

  if (new Date(otpRecord.expiresAt).getTime() <= Date.now()) {
    return c.json({ error: 'OTP has expired. Please request a new code.' }, 400);
  }

  if (otpRecord.attemptCount >= OTP_MAX_ATTEMPTS) {
    return c.json({ error: 'Maximum verification attempts exceeded. Request a new OTP.' }, 429);
  }

  const otpSecret = c.env.OTP_SECRET || 'dev-otp-secret';
  const expectedHash = await hmacSha256Hex(otpSecret, `${email}:${otp}`);

  if (!constantTimeEqual(expectedHash, otpRecord.otpHash)) {
    await db
      .update(otpRequests)
      .set({ attemptCount: otpRecord.attemptCount + 1 })
      .where(eq(otpRequests.id, otpRecord.id));

    const remaining = OTP_MAX_ATTEMPTS - (otpRecord.attemptCount + 1);
    return c.json(
      {
        error:
          remaining > 0
            ? `Invalid OTP. ${remaining} attempt(s) remaining.`
            : 'Maximum verification attempts exceeded. Request a new OTP.',
      },
      400
    );
  }

  // Mark OTP as single-use
  await db
    .update(otpRequests)
    .set({ usedAt: new Date().toISOString() })
    .where(eq(otpRequests.id, otpRecord.id));

  const adminUser = await db.select().from(users).where(eq(users.email, email)).get();
  if (!adminUser || !adminUser.isActive) {
    return c.json({ error: 'Admin account is inactive' }, 403);
  }

  // Create session
  const rawToken = generateRandomToken(32);
  const sessionSecret = c.env.SESSION_SECRET || 'dev-session-secret';
  const tokenHash = await hmacSha256Hex(sessionSecret, rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();

  await db.insert(sessions).values({
    id: newId(),
    userId: adminUser.id,
    tokenHash,
    expiresAt,
  });

  await recordAuditLog({
    db,
    userId: adminUser.id,
    action: 'ADMIN_LOGIN',
    entityType: 'user',
    entityId: adminUser.id,
  });

  setCookie(c, SESSION_COOKIE_NAME, rawToken, getCookieOptions(c));
  const authUser = await buildAuthUser(db, adminUser);

  return c.json({ user: authUser });
});

authRoutes.post('/login', async (c) => {
  const body = await c.req.json().catch(() => null);
  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return c.json({ error: parsed.error.issues[0]?.message ?? 'Invalid credentials' }, 400);
  }

  const { username, password } = parsed.data;
  const db = c.get('db');

  const rate = await checkRateLimit(db, `login:${username.toLowerCase()}`, 10, 5 * 60 * 1000);
  if (!rate.allowed) {
    return c.json(
      { error: `Too many login attempts. Try again in ${rate.retryAfterSeconds} seconds.` },
      429
    );
  }

  const userRow = await db.select().from(users).where(eq(users.username, username)).get();
  if (!userRow || !userRow.passwordHash || userRow.role === 'admin') {
    return c.json({ error: 'Invalid username or password' }, 401);
  }

  if (!userRow.isActive) {
    return c.json({ error: 'Account is inactive. Contact the administrator.' }, 403);
  }

  const valid = await verifyPassword(password, userRow.passwordHash);
  if (!valid) {
    return c.json({ error: 'Invalid username or password' }, 401);
  }

  const authUser = await buildAuthUser(db, userRow);
  if (userRow.role === 'counter' && !authUser.assignedEventId) {
    return c.json({ error: 'Counter is not assigned to an active event' }, 403);
  }

  const rawToken = generateRandomToken(32);
  const sessionSecret = c.env.SESSION_SECRET || 'dev-session-secret';
  const tokenHash = await hmacSha256Hex(sessionSecret, rawToken);
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();

  await db.insert(sessions).values({
    id: newId(),
    userId: userRow.id,
    tokenHash,
    expiresAt,
  });

  await recordAuditLog({
    db,
    userId: userRow.id,
    eventId: authUser.assignedEventId ?? null,
    action: 'USER_LOGIN',
    entityType: 'user',
    entityId: userRow.id,
  });

  setCookie(c, SESSION_COOKIE_NAME, rawToken, getCookieOptions(c));
  return c.json({ user: authUser });
});

authRoutes.post('/logout', async (c) => {
  const sessionId = c.get('sessionId');
  const db = c.get('db');
  if (sessionId) {
    await db
      .update(sessions)
      .set({ revokedAt: new Date().toISOString() })
      .where(eq(sessions.id, sessionId));
  }
  deleteCookie(c, SESSION_COOKIE_NAME, { path: '/' });
  return c.json({ ok: true });
});

authRoutes.get('/me', requireAuth, async (c) => {
  return c.json({ user: c.get('user') });
});
