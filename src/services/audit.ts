import type { Database } from '../db/client.js';
import { auditLogs } from '../db/schema.js';
import { newId } from '../utils/crypto.js';

export interface AuditInput {
  db: Database;
  userId: string | null;
  eventId?: string | null;
  action: string;
  entityType: string;
  entityId: string;
  previousValue?: unknown;
  newValue?: unknown;
}

function sanitizeForLog(val: unknown): string | null {
  if (val === undefined || val === null) return null;
  return JSON.stringify(val);
}

export async function recordAuditLog(input: AuditInput): Promise<void> {
  await input.db.insert(auditLogs).values({
    id: newId(),
    userId: input.userId,
    eventId: input.eventId ?? null,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId,
    previousValue: sanitizeForLog(input.previousValue),
    newValue: sanitizeForLog(input.newValue),
  });
}
