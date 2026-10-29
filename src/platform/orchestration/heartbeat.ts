import os from 'node:os';
import type { Db } from '../state/db.ts';

export function workerIdentity(): string {
  return `${os.hostname()}:${process.pid}`;
}

/**
 * Liveness signal for alert layer 3 (context/design.md §7). A worker that died
 * silently is the failure mode nobody notices until a client asks why their
 * request was never answered.
 */
export async function beat(db: Db, workerId: string, note?: string): Promise<void> {
  await db.query(
    `INSERT INTO worker_heartbeats (worker_id, last_seen_at, note)
     VALUES ($1, now(), $2)
     ON CONFLICT (worker_id) DO UPDATE SET last_seen_at = now(), note = EXCLUDED.note`,
    [workerId, note ?? null],
  );
}

export async function lastBeat(
  db: Db,
): Promise<{ worker_id: string; last_seen_at: Date; age_seconds: number } | null> {
  const rows = await db.query<{ worker_id: string; last_seen_at: Date; age_seconds: string }>(
    `SELECT worker_id, last_seen_at, EXTRACT(EPOCH FROM (now() - last_seen_at))::text AS age_seconds
       FROM worker_heartbeats ORDER BY last_seen_at DESC LIMIT 1`,
  );
  const row = rows[0];
  if (!row) return null;
  return { worker_id: row.worker_id, last_seen_at: row.last_seen_at, age_seconds: Number(row.age_seconds) };
}
