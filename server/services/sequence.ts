import { DatabaseSync } from 'node:sqlite';

export function nextSequenceCode(
  db: DatabaseSync,
  prefix: string,
  dateOrYear?: string,
  padLength = 3
): string {
  const cleanPrefix = (prefix || 'DOC').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const year = dateOrYear && /^\d{4}/.test(dateOrYear)
    ? dateOrYear.slice(0, 4)
    : String(new Date().getFullYear());
  const key = `${cleanPrefix}-${year}`;

  const row = db
    .prepare('SELECT last_seq FROM booking_sequences WHERE prefix_year = ?')
    .get(key) as { last_seq: number } | undefined;

  let nextSeq = 1;
  if (row) {
    nextSeq = row.last_seq + 1;
    db.prepare('UPDATE booking_sequences SET last_seq = ? WHERE prefix_year = ?').run(nextSeq, key);
  } else {
    db.prepare('INSERT INTO booking_sequences (prefix_year, last_seq) VALUES (?, ?)').run(key, nextSeq);
  }

  return `${cleanPrefix}-${year}-${String(nextSeq).padStart(padLength, '0')}`;
}
