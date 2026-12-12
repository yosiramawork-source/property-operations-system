/**
 * S3's only way into S1's property master: the versioned view
 * s1_property_lookup_v1 (ADR-0014 item 4, schema §11). Always with tenant_id,
 * read only, never the s1_* tables themselves.
 *
 * A missing view or a changed column is a broken contract, not "no unit
 * found": it fails permanently (DLQ, alert s3_contract_broken), so a prospect
 * is never told a unit is not listed because S1 changed shape.
 */
import type { Queryable } from '../../../platform/state/db.ts';
import { PermanentError } from '../../../shared/errors.ts';

export const PROPERTY_VIEW = 's1_property_lookup_v1';

/** Column -> information_schema data_type, as S3 reads them. */
export const PROPERTY_CONTRACT_COLUMNS: Readonly<Record<string, string>> = {
  tenant_id: 'text',
  property_id: 'text',
  label: 'text',
  aliases: 'ARRAY',
  unit_reference: 'text',
  address_line1: 'text',
  city: 'text',
  is_active: 'boolean',
};

export type PropertyRow = {
  property_id: string;
  label: string;
  aliases: string[];
  unit_reference: string | null;
  address_line1: string | null;
  city: string | null;
  is_active: boolean;
};

/** Columns the contract needs that the view does not have with the right type; empty when it holds. */
export async function contractProblems(db: Queryable): Promise<string[]> {
  const rows = await db.query<{ column_name: string; data_type: string }>(
    `SELECT column_name, data_type FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1`,
    [PROPERTY_VIEW],
  );
  const actual = new Map(rows.map((row) => [row.column_name, row.data_type]));
  return Object.entries(PROPERTY_CONTRACT_COLUMNS)
    .filter(([column, type]) => actual.get(column) !== type)
    .map(([column, type]) => (actual.has(column) ? `${column} is ${actual.get(column)}, expected ${type}` : `${column} is missing`));
}

/** Every unit of the tenant as the view shows it. A broken view throws PermanentError. */
export async function readProperties(db: Queryable, tenantId: string, options: { activeOnly?: boolean } = {}): Promise<PropertyRow[]> {
  try {
    return await db.query<PropertyRow>(
      `SELECT property_id, label, aliases, unit_reference, address_line1, city, is_active
         FROM ${PROPERTY_VIEW}
        WHERE tenant_id = $1 ${options.activeOnly ? 'AND is_active' : ''}
        ORDER BY label, unit_reference, property_id`,
      [tenantId],
    );
  } catch (error) {
    const code = (error as { code?: string }).code;
    // 42P01 undefined_table, 42703 undefined_column: the contract changed under us.
    if (code === '42P01' || code === '42703') {
      throw new PermanentError(`S1 property contract ${PROPERTY_VIEW} is broken: ${(error as Error).message}`, { contract: PROPERTY_VIEW });
    }
    throw error;
  }
}
