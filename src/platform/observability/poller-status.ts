import type { Db } from '../state/db.ts';

/**
 * Whether the mailbox is actually being read (migration 010, chaos test C6).
 * The poller records every attempt; the alert check compares the times.
 */

/** No successful poll for this long while the poller keeps trying: `mailbox_unreachable`. */
export const MAILBOX_UNREACHABLE_MINUTES = 10;
/** No attempt at all for this long: `poller_stale` (the poller process is gone). */
export const POLLER_STALE_MINUTES = 10;

export async function recordPollAttempt(
  db: Db,
  mailbox: string,
  result: { ok: true } | { ok: false; error: string },
): Promise<void> {
  if (result.ok) {
    await db.query(
      `INSERT INTO mail_poller_status (mailbox, last_attempt_at, last_success_at, last_error)
       VALUES ($1, now(), now(), NULL)
       ON CONFLICT (mailbox) DO UPDATE SET last_attempt_at = now(), last_success_at = now(), last_error = NULL`,
      [mailbox],
    );
    return;
  }
  await db.query(
    `INSERT INTO mail_poller_status (mailbox, last_attempt_at, last_success_at, last_error)
     VALUES ($1, now(), NULL, $2)
     ON CONFLICT (mailbox) DO UPDATE SET last_attempt_at = now(), last_error = EXCLUDED.last_error`,
    [mailbox, result.error.slice(0, 300)],
  );
}

export type PollerStatusRow = {
  mailbox: string;
  attempt_age_minutes: number;
  success_age_minutes: number | null;
  last_error: string | null;
};

export async function pollerStatus(db: Db, now: Date): Promise<PollerStatusRow[]> {
  const rows = await db.query<{ mailbox: string; attempt_age: string; success_age: string | null; last_error: string | null }>(
    `SELECT mailbox,
            (EXTRACT(EPOCH FROM ($1::timestamptz - last_attempt_at)) / 60)::text AS attempt_age,
            (EXTRACT(EPOCH FROM ($1::timestamptz - last_success_at)) / 60)::text AS success_age,
            last_error
       FROM mail_poller_status ORDER BY mailbox`,
    [now],
  );
  return rows.map((row) => ({
    mailbox: row.mailbox,
    attempt_age_minutes: Number(row.attempt_age),
    success_age_minutes: row.success_age === null ? null : Number(row.success_age),
    last_error: row.last_error,
  }));
}
