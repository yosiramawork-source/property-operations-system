/**
 * PostgreSQL access. One pool per process; every statement gets a server-side
 * timeout so a stuck query cannot hold a row lock forever
 * (context/rules.md §3.2, migrations hold `FOR UPDATE SKIP LOCKED` claims).
 */
import pg from 'pg';
import { log } from '../observability/logger.ts';

const { Pool } = pg;

export type Row = Record<string, unknown>;

export type Queryable = {
  query<T extends object = Row>(sql: string, params?: unknown[]): Promise<T[]>;
};

export type Db = Queryable & {
  /** Runs `fn` inside one transaction. No nested transactions by design. */
  tx<T>(fn: (client: Db) => Promise<T>): Promise<T>;
  close(): Promise<void>;
};

function wrap(client: pg.PoolClient): Db {
  return {
    async query<T extends object = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
      const result = await client.query(sql, params as unknown[]);
      return result.rows as T[];
    },
    async tx<T>(): Promise<T> {
      throw new Error('nested transactions are not supported');
    },
    async close(): Promise<void> {
      throw new Error('closing a transaction client is not allowed');
    },
  };
}

export function createDb(connectionString: string): Db {
  const pool = new Pool({
    connectionString,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    options: '-c statement_timeout=30000',
  });

  // An idle pooled connection that the server closes (a database restart, a
  // network drop) is reported as an 'error' event on the pool. Unhandled, that
  // event kills the process: in the chaos tests of 18 November 2026 a
  // `docker restart` of the database took the worker and the poller down with
  // it. The pool already drops the dead client; the next query opens a new one,
  // and a query that was in flight fails and is retried like any other.
  pool.on('error', (error: Error & { code?: string }) => {
    log('warn', 'db.idle_connection_lost', { code: error.code ?? null, error: error.message });
  });

  return {
    async query<T extends object = Row>(sql: string, params: unknown[] = []): Promise<T[]> {
      const result = await pool.query(sql, params as unknown[]);
      return result.rows as T[];
    },
    async tx<T>(fn: (client: Db) => Promise<T>): Promise<T> {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(wrap(client));
        await client.query('COMMIT');
        return result;
      } catch (error) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // The connection is already gone; the original error is the one worth reporting.
        }
        throw error;
      } finally {
        client.release();
      }
    },
    async close(): Promise<void> {
      await pool.end();
    },
  };
}
