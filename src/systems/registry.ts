/**
 * The systems this deployment runs (ADR-0011). The worker, the poller and the
 * server read this list instead of importing a system directly; the platform
 * itself never imports it. Adding a system means adding one line here.
 */
import { assertSystems, type SystemModule } from '../platform/system-module.ts';
import { s1System } from './s1-maintenance/system.ts';
import { s2System } from './s2-invoices/system.ts';
import { s3System } from './s3-leasing/system.ts';
import { s4System } from './s4-procurement/system.ts';

export const SYSTEMS: readonly SystemModule[] = [s1System, s2System, s3System, s4System];

assertSystems(SYSTEMS);
