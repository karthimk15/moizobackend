export const USER_ROLES = ['admin', 'organiser', 'counter'] as const;
export type UserRole = (typeof USER_ROLES)[number];

export const EVENT_STATUSES = ['upcoming', 'active', 'completed', 'archived'] as const;
export type EventStatus = (typeof EVENT_STATUSES)[number];

export const FIELD_MODES = ['required', 'optional', 'hidden'] as const;
export type FieldMode = (typeof FIELD_MODES)[number];

export const CONFIGURABLE_FIELDS = [
  'guest_name',
  'address',
  'phone_number',
  'amount',
  'side',
  'notes',
] as const;
export type ConfigurableField = (typeof CONFIGURABLE_FIELDS)[number];

export const MOI_SIDES = ['bride_side', 'groom_side', 'both'] as const;
export type MoiSide = (typeof MOI_SIDES)[number];

export const ENTRY_STATUSES = ['valid', 'voided'] as const;
export type EntryStatus = (typeof ENTRY_STATUSES)[number];

export const ASSIGNMENT_ROLES = ['organiser', 'counter'] as const;
export type AssignmentRole = (typeof ASSIGNMENT_ROLES)[number];

export interface AuthUser {
  id: string;
  name: string;
  username: string | null;
  email: string | null;
  phoneNumber: string | null;
  role: UserRole;
  isActive: boolean;
  canManageCounters?: boolean;
  canCloseEvents?: boolean;
  canEditOwnEntries?: boolean;
  assignedCounterId?: string | null;
  assignedCounterName?: string | null;
  assignedEventId?: string | null;
  assignedEventName?: string | null;
}

export interface EventFieldSetting {
  fieldName: ConfigurableField;
  fieldMode: FieldMode;
}

export const DEFAULT_EVENT_CATEGORIES = [
  'Marriage',
  'Engagement',
  'Birthday',
  'Housewarming',
  'Ear Piercing',
  'Baby Shower',
  'Puberty Ceremony',
  'Temple Function',
  'Other',
] as const;

export const QUICK_MOI_AMOUNTS_RUPEES = [100, 200, 500, 1000, 2000, 5000, 10000] as const;
