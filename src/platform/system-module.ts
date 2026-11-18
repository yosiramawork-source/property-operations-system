/**
 * What a system hands to the platform's processes (ADR-0011): its pipelines
 * for the worker, its email handler for the poller, its routes and pages for
 * the server. The list of systems lives outside the platform, in
 * src/systems/registry.ts, so the platform still imports no system.
 */
import type express from 'express';
import type { EmailHandler } from './adapters/email/router.ts';
import type { ServerDeps } from './http/server.ts';
import type { Pipeline } from './orchestration/types.ts';

export type SystemModule = {
  key: string;
  pipelines: readonly Pipeline[];
  emailHandler?: EmailHandler;
  registerHttp?: (app: express.Express, deps: ServerDeps) => void;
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
  for (const system of systems) {
    if (keys.has(system.key)) throw new Error(`system ${system.key} is registered twice`);
    keys.add(system.key);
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
    for (const system of systems) system.registerHttp?.(app, deps);
  };
}
