import crypto from 'node:crypto';
import { Request } from 'express';
import { Db } from '../db/connection.js';
import { nowIso } from '../utils/dates.js';

export interface AuditActor {
  id: string | null;
  name: string;
  role: string;
}

export function actorOf(req: Request): AuditActor {
  return { id: req.user!.id, name: req.user!.name, role: req.user!.role };
}

export async function logActivity(
  db: Db,
  actor: AuditActor,
  action: string,
  entityType: string,
  entityId: string | null,
  entityCode: string | null,
  summary: string,
  details?: Record<string, unknown>
): Promise<void> {
  await db.activity_logs.insert({
    id: crypto.randomUUID(),
    actor_id: actor.id,
    actor_name: actor.name,
    actor_role: actor.role,
    action,
    entity_type: entityType,
    entity_id: entityId,
    entity_code: entityCode,
    summary,
    details: details ?? null,
    created_at: nowIso(),
  });
}
