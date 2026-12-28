import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { DEFAULT_EVENT_CATEGORIES } from '../shared/index.js';
import * as schema from './schema.js';
import { hashPassword, newId } from '../utils/crypto.js';
import { eq } from 'drizzle-orm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(__dirname, '../../.env');
if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envPath);
}

async function seed() {
  const url = process.env.TURSO_DATABASE_URL ?? 'file:./local.db';
  const authToken = process.env.TURSO_AUTH_TOKEN;
  const adminEmail = (process.env.ADMIN_EMAIL ?? 'karthikeyanmksk@gmail.com').toLowerCase();

  const client = createClient({
    url,
    authToken: authToken || undefined,
  });
  const db = drizzle(client, { schema });

  // 1. Seed default categories
  const categoryMap = new Map<string, string>();
  for (const name of DEFAULT_EVENT_CATEGORIES) {
    const existing = await db
      .select()
      .from(schema.eventCategories)
      .where(eq(schema.eventCategories.categoryName, name))
      .get();
    if (existing) {
      categoryMap.set(name, existing.id);
    } else {
      const id = newId();
      await db.insert(schema.eventCategories).values({
        id,
        categoryName: name,
        isActive: true,
      });
      categoryMap.set(name, id);
    }
  }

  // 2. Seed admin user
  let adminUser = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.email, adminEmail))
    .get();

  if (!adminUser) {
    const adminId = newId();
    await db.insert(schema.users).values({
      id: adminId,
      name: 'System Admin',
      email: adminEmail,
      username: null,
      passwordHash: null,
      role: 'admin',
      isActive: true,
      canManageCounters: true,
      canCloseEvents: true,
      canEditOwnEntries: true,
    });
    adminUser = await db.select().from(schema.users).where(eq(schema.users.id, adminId)).get();
  }

  if (!adminUser) {
    throw new Error('Failed to create admin user');
  }

  // 3. Seed default app settings
  const defaultSettings: Array<{ key: string; value: string }> = [
    { key: 'appName', value: 'Moi Management' },
    { key: 'defaultCurrency', value: 'INR' },
    { key: 'allowCounterSelfEditDefault', value: 'false' },
  ];
  for (const s of defaultSettings) {
    const existing = await db
      .select()
      .from(schema.appSettings)
      .where(eq(schema.appSettings.key, s.key))
      .get();
    if (!existing) {
      await db.insert(schema.appSettings).values(s);
    }
  }

  // 4. Seed sample organiser & events if no events exist
  const existingEvents = await db.select().from(schema.events).limit(1);
  if (existingEvents.length === 0) {
    const organiserId = newId();
    await db.insert(schema.users).values({
      id: organiserId,
      name: 'Senthil Kumar',
      username: 'senthil',
      phoneNumber: '9876543210',
      passwordHash: await hashPassword('Organiser@123'),
      role: 'organiser',
      isActive: true,
      canManageCounters: true,
      canCloseEvents: true,
    });

    const marriageCatId = categoryMap.get('Marriage')!;
    const engagementCatId = categoryMap.get('Engagement')!;
    const birthdayCatId = categoryMap.get('Birthday')!;
    const housewarmingCatId = categoryMap.get('Housewarming')!;

    const weddingId = newId();
    const engagementId = newId();
    const birthdayId = newId();
    const housewarmingId = newId();

    await db.insert(schema.events).values([
      {
        id: weddingId,
        eventName: 'Arun & Priya Wedding',
        categoryId: marriageCatId,
        eventDate: '2026-12-28',
        venue: 'Sri Lakshmi Mahal, Madurai',
        brideName: 'Priya',
        groomName: 'Arun',
        description: 'Marriage reception and Moi collection',
        status: 'active',
        createdBy: adminUser.id,
        nextSerialNumber: 4,
      },
      {
        id: engagementId,
        eventName: 'Kavin Engagement',
        categoryId: engagementCatId,
        eventDate: '2027-01-10',
        venue: 'Karpagam Hall, Coimbatore',
        brideName: 'Divya',
        groomName: 'Kavin',
        status: 'upcoming',
        createdBy: adminUser.id,
        nextSerialNumber: 1,
      },
      {
        id: birthdayId,
        eventName: 'Ravi 60th Birthday',
        categoryId: birthdayCatId,
        eventDate: '2026-12-20',
        venue: 'Hotel Tamil Nadu, Trichy',
        status: 'completed',
        createdBy: adminUser.id,
        nextSerialNumber: 1,
      },
      {
        id: housewarmingId,
        eventName: 'Kumar Housewarming',
        categoryId: housewarmingCatId,
        eventDate: '2026-12-29',
        venue: 'Anna Nagar, Chennai',
        status: 'active',
        createdBy: adminUser.id,
        nextSerialNumber: 1,
      },
    ]);

    // Field settings for wedding & engagement (side = required)
    for (const evId of [weddingId, engagementId]) {
      await db.insert(schema.eventFieldSettings).values([
        { id: newId(), eventId: evId, fieldName: 'guest_name', fieldMode: 'required' },
        { id: newId(), eventId: evId, fieldName: 'address', fieldMode: 'required' },
        { id: newId(), eventId: evId, fieldName: 'phone_number', fieldMode: 'optional' },
        { id: newId(), eventId: evId, fieldName: 'amount', fieldMode: 'required' },
        { id: newId(), eventId: evId, fieldName: 'side', fieldMode: 'required' },
        { id: newId(), eventId: evId, fieldName: 'notes', fieldMode: 'optional' },
      ]);
    }

    // Field settings for birthday & housewarming (side = hidden)
    for (const evId of [birthdayId, housewarmingId]) {
      await db.insert(schema.eventFieldSettings).values([
        { id: newId(), eventId: evId, fieldName: 'guest_name', fieldMode: 'required' },
        { id: newId(), eventId: evId, fieldName: 'address', fieldMode: 'required' },
        { id: newId(), eventId: evId, fieldName: 'phone_number', fieldMode: 'optional' },
        { id: newId(), eventId: evId, fieldName: 'amount', fieldMode: 'required' },
        { id: newId(), eventId: evId, fieldName: 'side', fieldMode: 'hidden' },
        { id: newId(), eventId: evId, fieldName: 'notes', fieldMode: 'optional' },
      ]);
    }

    // Assign organiser to wedding & housewarming
    await db.insert(schema.eventUserAssignments).values([
      { id: newId(), eventId: weddingId, userId: organiserId, assignmentRole: 'organiser' },
      { id: newId(), eventId: housewarmingId, userId: organiserId, assignmentRole: 'organiser' },
    ]);

    // Seed 3 counters for Arun & Priya Wedding
    const counter1UserId = newId();
    const counter2UserId = newId();
    const counter3UserId = newId();
    const counterPassHash = await hashPassword('Counter@123');

    await db.insert(schema.users).values([
      {
        id: counter1UserId,
        name: 'Murugan',
        username: 'counter01',
        passwordHash: counterPassHash,
        role: 'counter',
        isActive: true,
        canEditOwnEntries: true,
      },
      {
        id: counter2UserId,
        name: 'Karthik',
        username: 'counter02',
        passwordHash: counterPassHash,
        role: 'counter',
        isActive: true,
        canEditOwnEntries: false,
      },
      {
        id: counter3UserId,
        name: 'Velu',
        username: 'counter03',
        passwordHash: counterPassHash,
        role: 'counter',
        isActive: true,
        canEditOwnEntries: false,
      },
    ]);

    const counter1Id = newId();
    const counter2Id = newId();
    const counter3Id = newId();

    await db.insert(schema.counters).values([
      { id: counter1Id, eventId: weddingId, counterName: 'Counter 01', userId: counter1UserId, isActive: true },
      { id: counter2Id, eventId: weddingId, counterName: 'Counter 02', userId: counter2UserId, isActive: true },
      { id: counter3Id, eventId: weddingId, counterName: 'Counter 03', userId: counter3UserId, isActive: true },
    ]);

    await db.insert(schema.eventUserAssignments).values([
      { id: newId(), eventId: weddingId, userId: counter1UserId, assignmentRole: 'counter' },
      { id: newId(), eventId: weddingId, userId: counter2UserId, assignmentRole: 'counter' },
      { id: newId(), eventId: weddingId, userId: counter3UserId, assignmentRole: 'counter' },
    ]);

    // Sample Moi entries for wedding
    await db.insert(schema.moiEntries).values([
      {
        id: newId(),
        eventId: weddingId,
        serialNumber: 1,
        counterId: counter1Id,
        guestName: 'Kumaravel',
        address: 'Thirunagar, Madurai',
        phoneNumber: '9842100001',
        amountPaise: 500000, // ₹5,000
        side: 'groom_side',
        status: 'valid',
        idempotencyKey: 'seed-entry-1',
        createdBy: counter1UserId,
        updatedBy: counter1UserId,
      },
      {
        id: newId(),
        eventId: weddingId,
        serialNumber: 2,
        counterId: counter2Id,
        guestName: 'Meenakshi Sundaram',
        address: 'KK Nagar, Madurai',
        phoneNumber: '9842100002',
        amountPaise: 200000, // ₹2,000
        side: 'bride_side',
        status: 'valid',
        idempotencyKey: 'seed-entry-2',
        createdBy: counter2UserId,
        updatedBy: counter2UserId,
      },
      {
        id: newId(),
        eventId: weddingId,
        serialNumber: 3,
        counterId: counter1Id,
        guestName: 'Anandhi',
        address: 'Anna Nagar, Madurai',
        amountPaise: 100000, // ₹1,000
        side: 'both',
        status: 'valid',
        idempotencyKey: 'seed-entry-3',
        createdBy: counter1UserId,
        updatedBy: counter1UserId,
      },
    ]);
  }

  console.log('Seed completed successfully.');
  client.close();
}

seed().catch((err) => {
  console.error('Seed failed:', err);
  process.exit(1);
});
