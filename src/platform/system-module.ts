/**
 * What a system hands to the platform's processes (ADR-0011): its pipelines
 * for the worker, its email handler for the poller, its routes and pages for
 * the server. The list of systems lives outside the platform, in
 * src/systems/registry.ts, so the platform still imports no system.
 */
import type express from 'express';
import type { EmailHandler } from './adapters/email/router.ts';
import { setNavLinks, type NavLink } from './http/html.ts';
import type { ServerDeps } from './http/server.ts';
import type { BounceHook, BounceTarget } from './notifications/bounces.ts';
import type { NotificationTable } from './notifications/send-once.ts';
import type { Alert } from './observability/metrics.ts';
import type { Pipeline } from './orchestration/types.ts';
import type { Db } from './state/db.ts';

export type SystemModule = {
  key: string;
  pipelines: readonly Pipeline[];
  emailHandler?: EmailHandler;
  /** The system's notification tables for the platform's send-once (ADR-0014 item 1). */
  notificationTables?: readonly NotificationTable[];
  /** What the system writes when one of those emails bounces, e.g. its timeline (ADR-0019). */
  onEmailBounced?: BounceHook;
  registerHttp?: (app: express.Express, deps: ServerDeps) => void;
  /** The system's entry in the page header. */
  uiNav?: NavLink;
  /** Alerts only this system can compute; scripts/alerts.ts adds them to the platform's own. */
  checkAlerts?: (db: Db, now: Date) => Promise<Alert[]>;
  /** The system's part of the weekly report, as text (scripts/weekly-report.ts). */
  weeklySection?: (db: Db, input: { tenantId: string; from: Date; to: Date }) => Promise<string>;
  /** The system's own data retention (scripts/retention.ts --attachments). */
  applyRetention?: (db: Db, input: { apply: boolean; attachmentDir: string; now?: Date }) => Promise<Record<string, number>>;
};

/**
 * Checks that the list can run side by side: unique system keys, pipelines
 * that carry their own system's key, and event types that point to exactly one
 * pipeline. The worker picks a pipeline by event type, so two systems with the
 * same event type would run each other's work.
 */
export function assertSystems(systems: readonly SystemModule[]): void {
  const keys = new Set<string>();
  const eventTypes = new Map<string, string>();
  const tables = new Map<string, string>();
  for (const system of systems) {
    if (keys.has(system.key)) throw new Error(`system ${system.key} is registered twice`);
    keys.add(system.key);
    for (const table of system.notificationTables ?? []) {
      const owner = tables.get(table.table);
      if (owner) throw new Error(`notification table ${table.table} is registered by ${owner} and ${system.key}`);
      tables.set(table.table, system.key);
    }
    for (const pipeline of system.pipelines) {
      if (pipeline.systemKey !== system.key) {
        throw new Error(`pipeline ${pipeline.eventType} says ${pipeline.systemKey} but is registered by ${system.key}`);
      }
      const owner = eventTypes.get(pipeline.eventType);
      if (owner) throw new Error(`event type ${pipeline.eventType} is registered by ${owner} and ${system.key}`);
      eventTypes.set(pipeline.eventType, system.key);
    }
  }
}

/** A declared notification table with the system it belongs to, for platform alerts. */
export type SystemNotificationTable = { systemKey: string; table: NotificationTable };

/** Every notification table the systems declare: what `notification_failure_rate` reads (ADR-0017 item 1). */
export function notificationTablesOf(systems: readonly SystemModule[]): SystemNotificationTable[] {
  return systems.flatMap((system) => (system.notificationTables ?? []).map((table) => ({ systemKey: system.key, table })));
}

/** Every notification table with its system's bounce hook: what the poller matches a bounce against (ADR-0019). */
export function bounceTargetsOf(systems: readonly SystemModule[]): BounceTarget[] {
  return systems.flatMap((system) =>
    (system.notificationTables ?? []).map((table) => ({ systemKey: system.key, table, ...(system.onEmailBounced ? { onBounced: system.onEmailBounced } : {}) })),
  );
}

export function pipelinesOf(systems: readonly SystemModule[]): Pipeline[] {
  return systems.flatMap((system) => [...system.pipelines]);
}

export function emailHandlersOf(systems: readonly SystemModule[]): Record<string, EmailHandler> {
  const handlers: Record<string, EmailHandler> = {};
  for (const system of systems) {
    if (system.emailHandler) handlers[system.key] = system.emailHandler;
  }
  return handlers;
}

export function registerHttpOf(systems: readonly SystemModule[]): (app: express.Express, deps: ServerDeps) => void {
  return (app, deps) => {
    setNavLinks(systems.flatMap((system) => (system.uiNav ? [system.uiNav] : [])));
    for (const system of systems) system.registerHttp?.(app, deps);
  };
}

export async function systemAlertsOf(systems: readonly SystemModule[], db: Db, now: Date): Promise<Alert[]> {
  const alerts: Alert[] = [];
  for (const system of systems) {
    if (system.checkAlerts) alerts.push(...(await system.checkAlerts(db, now)));
  }
  return alerts;
}
