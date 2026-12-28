import { sql } from 'drizzle-orm';
import {
  index,
  integer,
  sqliteTable,
  text,
  uniqueIndex,
} from 'drizzle-orm/sqlite-core';

export const users = sqliteTable(
  'users',
  {
    id: text('id').primaryKey(),
    name: text('name').notNull(),
    username: text('username'),
    email: text('email'),
    phoneNumber: text('phone_number'),
    passwordHash: text('password_hash'),
    role: text('role', { enum: ['admin', 'organiser', 'counter'] }).notNull(),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    canManageCounters: integer('can_manage_counters', { mode: 'boolean' }).notNull().default(false),
    canCloseEvents: integer('can_close_events', { mode: 'boolean' }).notNull().default(false),
    canEditOwnEntries: integer('can_edit_own_entries', { mode: 'boolean' }).notNull().default(false),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('users_username_unique').on(table.username),
    uniqueIndex('users_email_unique').on(table.email),
    index('users_role_idx').on(table.role),
  ]
);

export const eventCategories = sqliteTable(
  'event_categories',
  {
    id: text('id').primaryKey(),
    categoryName: text('category_name').notNull(),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
  },
  (table) => [uniqueIndex('event_categories_name_unique').on(table.categoryName)]
);

export const events = sqliteTable(
  'events',
  {
    id: text('id').primaryKey(),
    eventName: text('event_name').notNull(),
    categoryId: text('category_id')
      .notNull()
      .references(() => eventCategories.id),
    eventDate: text('event_date').notNull(),
    venue: text('venue').notNull(),
    brideName: text('bride_name'),
    groomName: text('groom_name'),
    description: text('description'),
    status: text('status', { enum: ['upcoming', 'active', 'completed', 'archived'] })
      .notNull()
      .default('active'),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    nextSerialNumber: integer('next_serial_number').notNull().default(1),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    index('events_status_idx').on(table.status),
    index('events_date_idx').on(table.eventDate),
  ]
);

export const eventUserAssignments = sqliteTable(
  'event_user_assignments',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    assignmentRole: text('assignment_role', { enum: ['organiser', 'counter'] }).notNull(),
  },
  (table) => [
    uniqueIndex('event_user_unique').on(table.eventId, table.userId),
    index('event_user_user_idx').on(table.userId),
  ]
);

export const counters = sqliteTable(
  'counters',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    counterName: text('counter_name').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    isActive: integer('is_active', { mode: 'boolean' }).notNull().default(true),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    index('counters_event_idx').on(table.eventId),
    index('counters_user_idx').on(table.userId),
    uniqueIndex('counters_event_name_unique').on(table.eventId, table.counterName),
  ]
);

export const eventFieldSettings = sqliteTable(
  'event_field_settings',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    fieldName: text('field_name', {
      enum: ['guest_name', 'address', 'phone_number', 'amount', 'side', 'notes'],
    }).notNull(),
    fieldMode: text('field_mode', { enum: ['required', 'optional', 'hidden'] }).notNull(),
  },
  (table) => [uniqueIndex('event_field_unique').on(table.eventId, table.fieldName)]
);

export const moiEntries = sqliteTable(
  'moi_entries',
  {
    id: text('id').primaryKey(),
    eventId: text('event_id')
      .notNull()
      .references(() => events.id, { onDelete: 'cascade' }),
    serialNumber: integer('serial_number').notNull(),
    counterId: text('counter_id').references(() => counters.id),
    guestName: text('guest_name').notNull(),
    address: text('address').notNull().default(''),
    phoneNumber: text('phone_number'),
    amountPaise: integer('amount_paise').notNull(),
    side: text('side', { enum: ['bride_side', 'groom_side', 'both'] }),
    notes: text('notes'),
    status: text('status', { enum: ['valid', 'voided'] }).notNull().default('valid'),
    idempotencyKey: text('idempotency_key').notNull(),
    createdBy: text('created_by')
      .notNull()
      .references(() => users.id),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    updatedBy: text('updated_by')
      .notNull()
      .references(() => users.id),
    updatedAt: text('updated_at')
      .notNull()
      .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
    voidReason: text('void_reason'),
  },
  (table) => [
    uniqueIndex('moi_entries_event_serial_unique').on(table.eventId, table.serialNumber),
    uniqueIndex('moi_entries_event_idempotency_unique').on(table.eventId, table.idempotencyKey),
    index('moi_entries_event_idx').on(table.eventId),
    index('moi_entries_counter_idx').on(table.counterId),
    index('moi_entries_guest_name_idx').on(table.guestName),
    index('moi_entries_created_at_idx').on(table.createdAt),
  ]
);

export const otpRequests = sqliteTable(
  'otp_requests',
  {
    id: text('id').primaryKey(),
    email: text('email').notNull(),
    otpHash: text('otp_hash').notNull(),
    expiresAt: text('expires_at').notNull(),
    attemptCount: integer('attempt_count').notNull().default(0),
    usedAt: text('used_at'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [index('otp_requests_email_idx').on(table.email, table.createdAt)]
);

export const sessions = sqliteTable(
  'sessions',
  {
    id: text('id').primaryKey(),
    userId: text('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    expiresAt: text('expires_at').notNull(),
    revokedAt: text('revoked_at'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    uniqueIndex('sessions_token_hash_unique').on(table.tokenHash),
    index('sessions_user_idx').on(table.userId),
  ]
);

export const auditLogs = sqliteTable(
  'audit_logs',
  {
    id: text('id').primaryKey(),
    userId: text('user_id').references(() => users.id),
    eventId: text('event_id').references(() => events.id, { onDelete: 'set null' }),
    action: text('action').notNull(),
    entityType: text('entity_type').notNull(),
    entityId: text('entity_id').notNull(),
    previousValue: text('previous_value'),
    newValue: text('new_value'),
    createdAt: text('created_at')
      .notNull()
      .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
  },
  (table) => [
    index('audit_logs_event_idx').on(table.eventId),
    index('audit_logs_created_at_idx').on(table.createdAt),
  ]
);

export const appSettings = sqliteTable('app_settings', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
  updatedAt: text('updated_at')
    .notNull()
    .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`),
});

export const rateLimits = sqliteTable('rate_limits', {
  key: text('key').primaryKey(),
  count: integer('count').notNull().default(0),
  windowStart: text('window_start').notNull(),
});
