import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { nowIso } from '../utils/dates.js';

export interface AuditActor {
  id: string | null;
  name: string;
  role: string;
}

export function logActivity(
  db: DatabaseSync,
  actor: AuditActor,
  action: string,
  entityType: string,
  entityId: string | null,
  entityCode: string | null,
  summary: string,
  details?: Record<string, unknown>
): void {
  db.prepare(
    `INSERT INTO activity_logs (id, actor_id, actor_name, actor_role, action, entity_type, entity_id, entity_code, summary, details_json, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(
    crypto.randomUUID(),
    actor.id,
    actor.name,
    actor.role,
    action,
    entityType,
    entityId,
    entityCode,
    summary,
    details ? JSON.stringify(details) : null,
    nowIso()
  );
}
