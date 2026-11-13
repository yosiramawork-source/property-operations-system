import type { Step } from '../../../platform/orchestration/types.ts';
import { addTimelineEvent } from '../domain/status.ts';
import { findLocationMentions } from '../domain/location-mentions.ts';
import { matchProperty, type ContactRow, type PropertyMatchResult, type PropertyRow } from '../domain/property-match.ts';
import { loadS1Config } from '../domain/system-config.ts';
import { loadEventPayload, loadRequest, loadSourceText } from '../state/requests.ts';
import type { PrepareOutput } from './prepare.ts';
import { requireExtraction } from './extract.ts';

export const matchPropertyStep: Step = {
  name: 'match_property',
  async run(ctx) {
    const prepare = ctx.outputs.prepare as PrepareOutput;
    const request = await loadRequest(ctx.db, ctx.tenant.tenantId, prepare.requestId);
    const extraction = requireExtraction(ctx.outputs);
    const config = await loadS1Config(ctx.db, ctx.tenant.tenantId);

    const properties = await ctx.db.query<PropertyRow>(
      `SELECT id, label, unit_reference, normalized_address, aliases, is_active
         FROM s1_properties WHERE tenant_id = $1 AND is_active = true`,
      [ctx.tenant.tenantId],
    );
    const contacts = await ctx.db.query<ContactRow>(
      'SELECT id, email, property_id, role FROM s1_contacts WHERE tenant_id = $1',
      [ctx.tenant.tenantId],
    );

    const payload = await ctx.db.query<{ payload: { from: { address: string } } }>(
      'SELECT payload FROM events WHERE id = $1',
      [ctx.eventId],
    );
    const contactEmail = payload[0]?.payload.from.address ?? null;

    const modelMatch = matchProperty({
      refs: {
        property: extraction.property_reference,
        unit: extraction.unit_reference,
        contactEmail,
      },
      properties,
      contacts,
      thresholds: { accept: config.thresholds.property, conflictGap: config.thresholds.conflictGap },
    });

    // The model returns one property and one unit. When the reporter named more
    // than one, accepting the model's pick would create one work order and drop
    // the other location without a trace, so a human decides instead.
    const locations = findLocationMentions(
      await loadSourceText(ctx.db, request, await loadEventPayload(ctx.db, ctx.eventId)),
      properties,
    );
    const match: PropertyMatchResult = locations.multiple
      ? { ...modelMatch, propertyId: null, method: null, conflict: true, locations }
      : modelMatch;

    // A matched unit record knows its own unit number; the reporter does not
    // have to repeat it for the request to be complete.
    const matchedProperty = properties.find((property) => property.id === match.propertyId);
    const unit = locations.multiple ? null : (extraction.unit_reference ?? matchedProperty?.unit_reference ?? null);

    await ctx.db.query(
      `UPDATE s1_requests
          SET property_id = $3, unit_reference = COALESCE($4, unit_reference), updated_at = now()
        WHERE tenant_id = $1 AND id = $2`,
      [ctx.tenant.tenantId, request.id, match.propertyId, unit],
    );

    await addTimelineEvent(ctx.db, {
      tenantId: ctx.tenant.tenantId,
      requestId: request.id,
      eventType: 'property_matched',
      actorType: 'system',
      reason: locations.multiple ? 'multiple_locations' : (match.method ?? 'no_match'),
      payload: {
        property_id: match.propertyId,
        score: match.score,
        conflict: match.conflict,
        candidates: match.candidates,
        references: {
          property: extraction.property_reference,
          unit: extraction.unit_reference,
        },
        mentioned: { buildings: locations.buildings, units: locations.units },
      },
    });

    return { kind: 'continue', output: { match } };
  },
};
