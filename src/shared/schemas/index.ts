import { z } from 'zod';
import {
  CONFIGURABLE_FIELDS,
  ENTRY_STATUSES,
  EVENT_STATUSES,
  FIELD_MODES,
  MOI_SIDES,
  USER_ROLES,
} from '../types/index.js';

export const requestAdminOtpSchema = z.object({
  email: z.string().trim().email('Valid email address is required').toLowerCase(),
});

export const verifyAdminOtpSchema = z.object({
  email: z.string().trim().email('Valid email address is required').toLowerCase(),
  otp: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'OTP must be a 6-digit code'),
});

export const loginSchema = z.object({
  username: z.string().trim().min(2, 'Username is required').max(64),
  password: z.string().min(4, 'Password is required').max(128),
});

export const createUserSchema = z.object({
  name: z.string().trim().min(2, 'Full name is required').max(120),
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(64)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Username may contain letters, numbers, ., _, -'),
  password: z.string().min(6, 'Password must be at least 6 characters').max(128),
  phoneNumber: z.string().trim().max(20).optional().nullable(),
  role: z.enum(['organiser', 'counter']),
  isActive: z.boolean().default(true),
  canManageCounters: z.boolean().default(false),
  canCloseEvents: z.boolean().default(false),
  canEditOwnEntries: z.boolean().default(false),
});

export const updateUserSchema = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  phoneNumber: z.string().trim().max(20).optional().nullable(),
  password: z.string().min(6).max(128).optional(),
  isActive: z.boolean().optional(),
  canManageCounters: z.boolean().optional(),
  canCloseEvents: z.boolean().optional(),
  canEditOwnEntries: z.boolean().optional(),
});

export const createCategorySchema = z.object({
  categoryName: z.string().trim().min(2, 'Category name is required').max(80),
  isActive: z.boolean().default(true),
});

export const updateCategorySchema = z.object({
  categoryName: z.string().trim().min(2).max(80).optional(),
  isActive: z.boolean().optional(),
});

export const fieldSettingItemSchema = z.object({
  fieldName: z.enum(CONFIGURABLE_FIELDS),
  fieldMode: z.enum(FIELD_MODES),
});

export const updateEventFieldSettingsSchema = z.object({
  settings: z
    .array(fieldSettingItemSchema)
    .min(1)
    .refine(
      (items) => {
        const guest = items.find((i) => i.fieldName === 'guest_name');
        const amount = items.find((i) => i.fieldName === 'amount');
        return (!guest || guest.fieldMode === 'required') && (!amount || amount.fieldMode === 'required');
      },
      { message: 'Guest name and Moi amount must always be required' }
    ),
});

export const createEventSchema = z.object({
  eventName: z.string().trim().min(2, 'Event name is required').max(150),
  categoryId: z.string().trim().min(1, 'Category is required'),
  eventDate: z.string().trim().min(4, 'Event date is required'),
  venue: z.string().trim().min(2, 'Venue is required').max(200),
  brideName: z.string().trim().max(120).optional().nullable(),
  groomName: z.string().trim().max(120).optional().nullable(),
  description: z.string().trim().max(500).optional().nullable(),
  status: z.enum(EVENT_STATUSES).default('active'),
  organiserIds: z.array(z.string().trim().min(1)).default([]),
  fieldSettings: z.array(fieldSettingItemSchema).optional(),
});

export const updateEventSchema = z.object({
  eventName: z.string().trim().min(2).max(150).optional(),
  categoryId: z.string().trim().min(1).optional(),
  eventDate: z.string().trim().min(4).optional(),
  venue: z.string().trim().min(2).max(200).optional(),
  brideName: z.string().trim().max(120).optional().nullable(),
  groomName: z.string().trim().max(120).optional().nullable(),
  description: z.string().trim().max(500).optional().nullable(),
  status: z.enum(EVENT_STATUSES).optional(),
});

export const eventAssignmentsSchema = z.object({
  organiserIds: z.array(z.string().trim().min(1)),
});

export const createCounterSchema = z.object({
  counterName: z.string().trim().min(2, 'Counter name is required').max(80),
  operatorName: z.string().trim().min(2, 'Operator name is required').max(120),
  username: z
    .string()
    .trim()
    .min(3, 'Username must be at least 3 characters')
    .max(64)
    .regex(/^[a-zA-Z0-9._-]+$/, 'Username may contain letters, numbers, ., _, -'),
  password: z.string().min(6, 'Password must be at least 6 characters').max(128),
  isActive: z.boolean().default(true),
  canEditOwnEntries: z.boolean().default(false),
});

export const updateCounterSchema = z.object({
  counterName: z.string().trim().min(2).max(80).optional(),
  operatorName: z.string().trim().min(2).max(120).optional(),
  password: z.string().min(6).max(128).optional(),
  isActive: z.boolean().optional(),
  canEditOwnEntries: z.boolean().optional(),
  eventId: z.string().trim().min(1).optional(),
});

export const createMoiEntrySchema = z.object({
  guestName: z.string().trim().min(1, 'Guest name is required').max(150),
  address: z.string().trim().max(250).optional().default(''),
  phoneNumber: z.string().trim().max(20).optional().nullable(),
  amountRupees: z
    .number({ invalid_type_error: 'Enter a valid Moi amount' })
    .positive('Amount must be greater than ₹0')
    .max(100_000_000, 'Amount exceeds maximum limit'),
  side: z.enum(MOI_SIDES).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  idempotencyKey: z.string().trim().min(8).max(128),
  counterId: z.string().trim().min(1).optional(),
  confirmDuplicate: z.boolean().optional().default(false),
});

export const updateMoiEntrySchema = z.object({
  guestName: z.string().trim().min(1).max(150).optional(),
  address: z.string().trim().max(250).optional(),
  phoneNumber: z.string().trim().max(20).optional().nullable(),
  amountRupees: z.number().positive().max(100_000_000).optional(),
  side: z.enum(MOI_SIDES).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const voidMoiEntrySchema = z.object({
  voidReason: z.string().trim().min(3, 'Void reason is required').max(300),
});

export const updateSettingsSchema = z.object({
  appName: z.string().trim().min(2).max(100).optional(),
  defaultCurrency: z.string().trim().min(1).max(10).optional(),
  allowCounterSelfEditDefault: z.boolean().optional(),
});

export { USER_ROLES, ENTRY_STATUSES, EVENT_STATUSES, FIELD_MODES, MOI_SIDES, CONFIGURABLE_FIELDS };
