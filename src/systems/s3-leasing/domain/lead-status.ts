/**
 * The lead's own status (design §1.2): what staff have done with a person.
 * Forward only, skipping allowed; any open status may become `lost`; a final
 * lead is never reopened. The system itself never moves a lead past `new`
 * (S3-A9): every later status is a person's action outside the system.
 */
export const LEAD_STATUSES = ['new', 'contacted', 'viewing_scheduled', 'applied', 'won', 'lost'] as const;
export type LeadStatus = (typeof LEAD_STATUSES)[number];

export const OPEN_LEAD_STATUSES: readonly LeadStatus[] = ['new', 'contacted', 'viewing_scheduled', 'applied'];

export const LOST_REASONS = ['no_response', 'chose_other', 'unit_unavailable', 'withdrew', 'application_declined', 'duplicate', 'other'] as const;
export type LostReason = (typeof LOST_REASONS)[number];

export const NOT_A_LEAD_REASONS = ['maintenance', 'spam', 'vendor_or_marketing', 'existing_tenant_other', 'other'] as const;
export type NotALeadReason = (typeof NOT_A_LEAD_REASONS)[number];

const ORDER: Record<LeadStatus, number> = { new: 0, contacted: 1, viewing_scheduled: 2, applied: 3, won: 4, lost: 4 };

export function isOpen(status: LeadStatus): boolean {
  return OPEN_LEAD_STATUSES.includes(status);
}

export function canMoveLead(from: LeadStatus, to: LeadStatus): boolean {
  if (!isOpen(from) || from === to) return false;
  if (to === 'lost') return true;
  return ORDER[to] > ORDER[from];
}
