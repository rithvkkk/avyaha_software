import { Db, Row } from '../db/connection.js';

async function nameMap(store: Db['users'], ids: unknown[]): Promise<Map<string, string>> {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return new Map();
  const rows = await store.many({ _id: { $in: unique } }, { project: { name: 1 } });
  return new Map(rows.map((r) => [r.id, r.name]));
}

/** Adds venue, property and staff names to rows that only store their ids. */
export async function withNames(db: Db, rows: Row[]): Promise<Row[]> {
  const [users, venues, properties] = await Promise.all([
    nameMap(db.users, rows.flatMap((r) => [r.created_by, r.updated_by, r.cancelled_by])),
    nameMap(db.venues, rows.map((r) => r.venue_id)),
    nameMap(db.properties, rows.map((r) => r.property_id)),
  ]);
  return rows.map((r) => ({
    ...r,
    venue_name: venues.get(r.venue_id) ?? null,
    property_name: properties.get(r.property_id) ?? null,
    created_by_name: users.get(r.created_by) ?? null,
    updated_by_name: users.get(r.updated_by) ?? null,
    cancelled_by_name: users.get(r.cancelled_by) ?? null,
  }));
}
