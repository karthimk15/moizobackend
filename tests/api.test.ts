import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { migrate } from 'drizzle-orm/libsql/migrator';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';
import * as schema from '../src/db/schema.js';
import { createApp } from '../src/app.js';
import { hashPassword, hmacSha256Hex, newId } from '../src/utils/crypto.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const TEST_DB_PATH = path.resolve(__dirname, '../test-moi.db');

let client: ReturnType<typeof createClient>;
let db: ReturnType<typeof drizzle<typeof schema>>;
let app: ReturnType<typeof createApp>;

const TEST_ENV = {
  TURSO_DATABASE_URL: `file:${TEST_DB_PATH}`,
  ADMIN_EMAIL: 'karthikeyanmksk@gmail.com',
  FRONTEND_URL: 'http://localhost:5173',
  SESSION_SECRET: 'test-session-secret-32-chars-minimum',
  OTP_SECRET: 'test-otp-secret-32-chars-minimum',
  ENVIRONMENT: 'test',
};

function extractCookie(res: Response): string {
  const setCookie = res.headers.get('set-cookie') ?? '';
  return setCookie.split(';')[0] ?? '';
}

async function req(
  pathUrl: string,
  options: RequestInit & { cookie?: string } = {}
): Promise<Response> {
  const headers = new Headers(options.headers);
  if (options.cookie) headers.set('Cookie', options.cookie);
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  return app.request(
    `http://localhost/api/v1${pathUrl}`,
    {
      ...options,
      headers,
    },
    TEST_ENV
  );
}

describe('Moi Management Backend API', () => {
  let adminCookie = '';
  let organiserCookie = '';
  let counter1Cookie = '';
  let counter2Cookie = '';
  let marriageCatId = '';
  let birthdayCatId = '';
  let weddingId = '';
  let unassignedEventId = '';
  let entry1Id = '';

  beforeAll(async () => {
    if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    client = createClient({ url: `file:${TEST_DB_PATH}` });
    db = drizzle(client, { schema });
    await migrate(db, { migrationsFolder: path.resolve(__dirname, '../drizzle') });
    app = createApp(db as unknown as Parameters<typeof createApp>[0]);

    // Seed categories & admin
    marriageCatId = newId();
    birthdayCatId = newId();
    await db.insert(schema.eventCategories).values([
      { id: marriageCatId, categoryName: 'Marriage', isActive: true },
      { id: birthdayCatId, categoryName: 'Birthday', isActive: true },
    ]);

    const adminId = newId();
    await db.insert(schema.users).values({
      id: adminId,
      name: 'System Admin',
      email: TEST_ENV.ADMIN_EMAIL,
      role: 'admin',
      isActive: true,
      canManageCounters: true,
      canCloseEvents: true,
      canEditOwnEntries: true,
    });
  });

  afterAll(() => {
    client.close();
    try {
      if (fs.existsSync(TEST_DB_PATH)) fs.unlinkSync(TEST_DB_PATH);
    } catch {
      // Ignore Windows file-lock delay on cleanup
    }
  });

  it('rejects unauthorised admin OTP request', async () => {
    const res = await req('/auth/admin/request-otp', {
      method: 'POST',
      body: JSON.stringify({ email: 'hacker@example.com' }),
    });
    expect(res.status).toBe(403);
  });

  it('completes Admin OTP login, enforces single-use and invalid OTP checks', async () => {
    // Insert a known OTP directly to test verification without email
    const otp = '482913';
    const otpHash = await hmacSha256Hex(TEST_ENV.OTP_SECRET, `${TEST_ENV.ADMIN_EMAIL}:${otp}`);
    await db.insert(schema.otpRequests).values({
      id: newId(),
      email: TEST_ENV.ADMIN_EMAIL,
      otpHash,
      expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
      attemptCount: 0,
    });

    // Wrong OTP
    const badRes = await req('/auth/admin/verify-otp', {
      method: 'POST',
      body: JSON.stringify({ email: TEST_ENV.ADMIN_EMAIL, otp: '000000' }),
    });
    expect(badRes.status).toBe(400);

    // Correct OTP
    const goodRes = await req('/auth/admin/verify-otp', {
      method: 'POST',
      body: JSON.stringify({ email: TEST_ENV.ADMIN_EMAIL, otp }),
    });
    expect(goodRes.status).toBe(200);
    adminCookie = extractCookie(goodRes);
    expect(adminCookie).toContain('moi_session=');

    // Single-use: reuse must fail
    const reuseRes = await req('/auth/admin/verify-otp', {
      method: 'POST',
      body: JSON.stringify({ email: TEST_ENV.ADMIN_EMAIL, otp }),
    });
    expect(reuseRes.status).toBe(400);
  });

  it('creates organiser, events, counters, and enforces event isolation', async () => {
    // Create organiser
    const orgRes = await req('/users', {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({
        name: 'Organiser One',
        username: 'org1',
        password: 'Password@123',
        role: 'organiser',
        isActive: true,
        canManageCounters: true,
        canCloseEvents: true,
      }),
    });
    expect(orgRes.status).toBe(201);
    const orgData = (await orgRes.json()) as { user: { id: string } };

    // Create assigned wedding event (side = required by default)
    const ev1Res = await req('/events', {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({
        eventName: 'Arun & Priya Wedding',
        categoryId: marriageCatId,
        eventDate: '2026-12-28',
        venue: 'Madurai',
        status: 'active',
        organiserIds: [orgData.user.id],
      }),
    });
    expect(ev1Res.status).toBe(201);
    weddingId = ((await ev1Res.json()) as { event: { id: string } }).event.id;

    // Create unassigned birthday event
    const ev2Res = await req('/events', {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({
        eventName: 'Unassigned Birthday',
        categoryId: birthdayCatId,
        eventDate: '2026-12-30',
        venue: 'Chennai',
        status: 'active',
        organiserIds: [],
      }),
    });
    expect(ev2Res.status).toBe(201);
    unassignedEventId = ((await ev2Res.json()) as { event: { id: string } }).event.id;

    // Organiser login
    const orgLogin = await req('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'org1', password: 'Password@123' }),
    });
    expect(orgLogin.status).toBe(200);
    organiserCookie = extractCookie(orgLogin);

    // Organiser cannot access unassigned event
    const forbiddenEv = await req(`/events/${unassignedEventId}`, { cookie: organiserCookie });
    expect(forbiddenEv.status).toBe(403);

    // Create 2 counters for wedding
    const c1Res = await req(`/events/${weddingId}/counters`, {
      method: 'POST',
      cookie: organiserCookie,
      body: JSON.stringify({
        counterName: 'Counter 01',
        operatorName: 'Op 1',
        username: 'c01',
        password: 'Password@123',
        isActive: true,
        canEditOwnEntries: true,
      }),
    });
    expect(c1Res.status).toBe(201);

    const c2Res = await req(`/events/${weddingId}/counters`, {
      method: 'POST',
      cookie: organiserCookie,
      body: JSON.stringify({
        counterName: 'Counter 02',
        operatorName: 'Op 2',
        username: 'c02',
        password: 'Password@123',
        isActive: true,
        canEditOwnEntries: false,
      }),
    });
    expect(c2Res.status).toBe(201);

    const c1Login = await req('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'c01', password: 'Password@123' }),
    });
    counter1Cookie = extractCookie(c1Login);

    const c2Login = await req('/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username: 'c02', password: 'Password@123' }),
    });
    counter2Cookie = extractCookie(c2Login);
  });

  it('enforces mandatory side field, idempotency, duplicate detection, and atomic serial numbers', async () => {
    // Missing mandatory side for marriage
    const missingSide = await req(`/events/${weddingId}/entries`, {
      method: 'POST',
      cookie: counter1Cookie,
      body: JSON.stringify({
        guestName: 'Kumaravel',
        address: 'Madurai',
        amountRupees: 1000,
        idempotencyKey: 'key-missing-side',
      }),
    });
    expect(missingSide.status).toBe(400);

    // Concurrent submissions from Counter 01 and Counter 02
    const [r1, r2, r3] = await Promise.all([
      req(`/events/${weddingId}/entries`, {
        method: 'POST',
        cookie: counter1Cookie,
        body: JSON.stringify({
          guestName: 'Kumaravel',
          address: 'Thirunagar',
          amountRupees: 1000,
          side: 'groom_side',
          idempotencyKey: 'concurrent-1',
        }),
      }),
      req(`/events/${weddingId}/entries`, {
        method: 'POST',
        cookie: counter2Cookie,
        body: JSON.stringify({
          guestName: 'Meenakshi',
          address: 'KK Nagar',
          amountRupees: 2000,
          side: 'bride_side',
          idempotencyKey: 'concurrent-2',
        }),
      }),
      req(`/events/${weddingId}/entries`, {
        method: 'POST',
        cookie: counter1Cookie,
        body: JSON.stringify({
          guestName: 'Suresh',
          address: 'Anna Nagar',
          amountRupees: 500,
          side: 'both',
          idempotencyKey: 'concurrent-3',
        }),
      }),
    ]);

    expect(r1.status).toBe(201);
    expect(r2.status).toBe(201);
    expect(r3.status).toBe(201);

    const d1 = (await r1.json()) as { entry: { id: string; serialNumber: number } };
    const d2 = (await r2.json()) as { entry: { id: string; serialNumber: number } };
    const d3 = (await r3.json()) as { entry: { id: string; serialNumber: number } };
    entry1Id = d1.entry.id;

    const serials = new Set([d1.entry.serialNumber, d2.entry.serialNumber, d3.entry.serialNumber]);
    expect(serials.size).toBe(3);

    // Idempotency retry returns existing entry without creating duplicate
    const retryRes = await req(`/events/${weddingId}/entries`, {
      method: 'POST',
      cookie: counter1Cookie,
      body: JSON.stringify({
        guestName: 'Kumaravel',
        address: 'Thirunagar',
        amountRupees: 1000,
        side: 'groom_side',
        idempotencyKey: 'concurrent-1',
      }),
    });
    expect(retryRes.status).toBe(200);
    const retryData = (await retryRes.json()) as { deduplicated: boolean };
    expect(retryData.deduplicated).toBe(true);

    // Duplicate guest warning
    const dupRes = await req(`/events/${weddingId}/entries`, {
      method: 'POST',
      cookie: counter2Cookie,
      body: JSON.stringify({
        guestName: 'Kumaravel',
        address: 'Thirunagar',
        amountRupees: 1500,
        side: 'groom_side',
        idempotencyKey: 'dup-check-1',
      }),
    });
    expect(dupRes.status).toBe(409);

    // Confirm duplicate proceeds
    const confirmDupRes = await req(`/events/${weddingId}/entries`, {
      method: 'POST',
      cookie: counter2Cookie,
      body: JSON.stringify({
        guestName: 'Kumaravel',
        address: 'Thirunagar',
        amountRupees: 1500,
        side: 'groom_side',
        idempotencyKey: 'dup-check-1',
        confirmDuplicate: true,
      }),
    });
    expect(confirmDupRes.status).toBe(201);
  });

  it('enforces counter isolation, voiding, financial totals, autocomplete, and exports', async () => {
    // Counter 1 sees only its own entries (2 entries: ₹1,000 + ₹500)
    const c1EntriesRes = await req(`/events/${weddingId}/entries`, { cookie: counter1Cookie });
    const c1Entries = (await c1EntriesRes.json()) as { entries: Array<{ id: string }> };
    expect(c1Entries.entries.length).toBe(2);

    // Counter cannot void entries
    const counterVoid = await req(`/entries/${entry1Id}/void`, {
      method: 'POST',
      cookie: counter1Cookie,
      body: JSON.stringify({ voidReason: 'Mistake' }),
    });
    expect(counterVoid.status).toBe(403);

    // Organiser voids entry1 (₹1,000)
    const orgVoid = await req(`/entries/${entry1Id}/void`, {
      method: 'POST',
      cookie: organiserCookie,
      body: JSON.stringify({ voidReason: 'Duplicate test void' }),
    });
    expect(orgVoid.status).toBe(200);

    // Financial total should exclude voided entry: 2000 + 500 + 1500 = ₹4,000 (400000 paise)
    const summaryRes = await req(`/events/${weddingId}/summary`, { cookie: organiserCookie });
    const summaryData = (await summaryRes.json()) as {
      summary: { totalPaise: number; totalEntries: number };
    };
    expect(summaryData.summary.totalEntries).toBe(3);
    expect(summaryData.summary.totalPaise).toBe(400_000);

    // Guest name autocomplete returns only names
    const suggestRes = await req(`/events/${weddingId}/suggestions/guests?q=Kum`, {
      cookie: counter1Cookie,
    });
    expect(suggestRes.status).toBe(200);
    const suggestData = (await suggestRes.json()) as { names: string[] };
    expect(suggestData.names).toContain('Kumaravel');

    // CSV & Excel exports
    const csvRes = await req(`/events/${weddingId}/export?format=csv`, {
      cookie: organiserCookie,
    });
    expect(csvRes.status).toBe(200);
    expect(csvRes.headers.get('content-type')).toContain('text/csv');

    const xlsxRes = await req(`/events/${weddingId}/export?format=xlsx`, {
      cookie: organiserCookie,
    });
    expect(xlsxRes.status).toBe(200);
    expect(xlsxRes.headers.get('content-type')).toContain('spreadsheetml');
  });
});
