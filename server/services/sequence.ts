import { Db } from '../db/connection.js';
import { todayYmd } from '../utils/dates.js';

/** Returns the next code such as VEN-2026-001. Runs inside the caller's transaction, so numbers never repeat. */
export async function nextSequenceCode(db: Db, prefix: string, date?: string, padLength = 3): Promise<string> {
  const cleanPrefix = prefix.toUpperCase().replace(/[^A-Z0-9]/g, '') || 'DOC';
  const key = `${cleanPrefix}-${(date || todayYmd()).slice(0, 4)}`;
  const counter = await db.counters.increment(key, 'seq');
  return `${key}-${String(counter.seq).padStart(padLength, '0')}`;
}
