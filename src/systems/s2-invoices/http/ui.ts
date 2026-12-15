import type express from 'express';
import type { Response } from 'express';
import type { AuthContext } from '../../../platform/http/auth.ts';
import { formatTime, html, page, sendHtml, type SafeHtml } from '../../../platform/http/html.ts';
import { authOf, type ServerDeps } from '../../../platform/http/server.ts';
import { timelineReason } from '../../../platform/http/timeline.ts';
import { expireOverdue } from '../../../platform/hitl/service.ts';
import { loadS2Config } from '../domain/config.ts';
import { REJECT_REASON_CODES } from '../domain/decision.ts';
import { exponentOf, formatMinor, parseAmount } from '../../../shared/money.ts';
import { toNumber, type InvoiceRow } from '../state/invoices.ts';
import { createExportBatch, decideInvoice, exportCsv, openTaskOf, rejectMatched } from './actions.ts';

/**
 * The invoice pages (S2 design §11–§12): the review queue, the payable list
 * with the export button, and one page per invoice with everything that was
 * read and checked. Server-rendered, no script, every value escaped: vendor
 * names and invoice text are written by outsiders.
 */

const NOTICES: Record<string, string> = {
  decided: 'Decision saved. The worker continues this invoice on its next pass.',
  rejected: 'Invoice taken back and rejected; its work order is free again.',
};

const canAct = (auth: AuthContext): boolean => auth.role !== 'property_manager';

function amount(minor: string | number | null, currency: string | null): string {
  const value = typeof minor === 'string' ? Number(minor) : minor;
  if (value === null || Number.isNaN(value)) return '—';
  return `${currency ?? ''} ${formatMinor(value, exponentOf(currency ?? 'USD'))}`.trim();
}

function field(body: Record<string, unknown>, name: string): string | undefined {
  const value = body[name];
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed === '' ? undefined : trimmed;
}

function hoursSince(date: Date): string {
  const hours = (Date.now() - new Date(date).getTime()) / 3_600_000;
  return hours < 48 ? `${hours.toFixed(1)} h` : `${(hours / 24).toFixed(1)} d`;
}

async function renderList(deps: ServerDeps, response: Response, outcome: { status?: number; notice?: string | null; error?: string | null } = {}): Promise<void> {
  const tenantId = deps.config.tenantId;
  const auth = authOf(response);
  await expireOverdue(deps.db);
  type Row = Pick<InvoiceRow, 'id' | 'vendor_name_raw' | 'invoice_number' | 'currency' | 'total_minor' | 'mr_reference' | 'status' | 'review_reasons' | 'created_at'>;
  const columns = `i.id, i.vendor_name_raw, i.invoice_number, i.currency, i.total_minor::text, i.mr_reference, i.status,
                   i.review_reasons, i.created_at`;
  const [review, payable, batches, recent] = await Promise.all([
    deps.db.query<Row>(`SELECT ${columns} FROM s2_invoices i WHERE i.tenant_id = $1 AND i.status = 'needs_review' ORDER BY i.created_at`, [tenantId]),
    deps.db.query<Row>(`SELECT ${columns} FROM s2_invoices i WHERE i.tenant_id = $1 AND i.status = 'matched' ORDER BY i.matched_at`, [tenantId]),
    deps.db.query<{ id: string; invoice_count: number; totals: Record<string, number>; created_by: string; created_at: Date }>(
      'SELECT id, invoice_count, totals, created_by, created_at FROM s2_export_batches WHERE tenant_id = $1 ORDER BY created_at DESC LIMIT 20',
      [tenantId],
    ),
    deps.db.query<Row>(`SELECT ${columns} FROM s2_invoices i WHERE i.tenant_id = $1 ORDER BY i.created_at DESC LIMIT 50`, [tenantId]),
  ]);

  const row = (invoice: Row, extra: SafeHtml | string = ''): SafeHtml => html`<tr>
    <td><a href="/ui/invoices/${invoice.id}">${invoice.vendor_name_raw ?? 'Unknown vendor'}</a></td>
    <td>${invoice.invoice_number ?? '—'}</td>
    <td>${amount(invoice.total_minor, invoice.currency)}</td>
    <td>${invoice.mr_reference ?? '—'}</td>
    ${extra}
  </tr>`;

  const body = html`
<section>
  <h2>Needs review (${review.length})</h2>
  ${review.length === 0
    ? html`<p class="muted">Nothing is waiting.</p>`
    : html`<table><tr><th>Vendor</th><th>Invoice</th><th>Total</th><th>MR</th><th>Why</th><th>Waiting</th></tr>
      ${review.map((invoice) => row(invoice, html`<td>${invoice.review_reasons.join(', ')}</td><td>${hoursSince(invoice.created_at)}</td>`))}</table>`}
</section>
<section>
  <h2>Ready to pay (${payable.length})</h2>
  <p class="muted">Matched to a completed work order. Paying them happens in the accounting system, from an export.</p>
  ${payable.length === 0
    ? html`<p class="muted">No invoice is ready.</p>`
    : html`<table><tr><th>Vendor</th><th>Invoice</th><th>Total</th><th>MR</th></tr>${payable.map((invoice) => row(invoice))}</table>
      ${canAct(auth) ? html`<form method="post" action="/ui/invoices/export"><button type="submit">Create export batch (${payable.length})</button></form>` : ''}`}
</section>
<section>
  <h2>Export batches</h2>
  ${batches.length === 0
    ? html`<p class="muted">No batch yet.</p>`
    : html`<table><tr><th>Batch</th><th>Invoices</th><th>Totals</th><th>By</th><th>When</th></tr>
      ${batches.map((batch) => html`<tr><td><a href="/ui/invoices/exports/${batch.id}">${batch.id}.csv</a></td><td>${batch.invoice_count}</td>
        <td>${Object.entries(batch.totals).map(([currency, minor]) => amount(minor, currency)).join(', ')}</td>
        <td>${batch.created_by}</td><td>${formatTime(batch.created_at)}</td></tr>`)}</table>`}
</section>
<section>
  <h2>Latest invoices</h2>
  <table><tr><th>Vendor</th><th>Invoice</th><th>Total</th><th>MR</th><th>Status</th><th>Received</th></tr>
  ${recent.map((invoice) => row(invoice, html`<td>${invoice.status}</td><td>${formatTime(invoice.created_at)}</td>`))}</table>
</section>`;
  sendHtml(response, outcome.status ?? 200, page({ title: 'Invoices', body, operator: auth, notice: outcome.notice ?? null, error: outcome.error ?? null }));
}

type Candidate = { work_order_id: string; reference_code: string; property: string | null; unit: string | null; assignee: string | null; vendor_matches: boolean };

async function renderDetail(
  deps: ServerDeps,
  response: Response,
  invoiceId: string,
  outcome: { status?: number; notice?: string | null; error?: string | null } = {},
): Promise<void> {
  const tenantId = deps.config.tenantId;
  const auth = authOf(response);
  const invoices = await deps.db.query<InvoiceRow & { vendor_name: string | null }>(
    `SELECT i.*, to_char(i.invoice_date, 'YYYY-MM-DD') AS invoice_date, to_char(i.due_date, 'YYYY-MM-DD') AS due_date,
            i.total_minor::text, i.subtotal_minor::text, i.tax_minor::text, v.name AS vendor_name
       FROM s2_invoices i LEFT JOIN s2_vendors v ON v.id = i.vendor_id AND v.tenant_id = i.tenant_id
      WHERE i.tenant_id = $1 AND i.id = $2`,
    [tenantId, invoiceId],
  );
  const invoice = invoices[0];
  if (!invoice) {
    sendHtml(response, 404, page({ title: 'Not found', operator: auth, error: 'This invoice does not exist.', body: html`<p><a href="/ui/invoices">Back to invoices</a></p>` }));
    return;
  }
  const [documents, checks, timeline, matches, vendors, task] = await Promise.all([
    deps.db.query<{ kind: string; is_invoice_source: boolean; filename: string | null; text_status: string; page_count: number | null; extracted_text: string | null; bytes: number | null }>(
      `SELECT kind, is_invoice_source, filename, text_status, page_count, extracted_text, bytes FROM s2_invoice_documents
        WHERE tenant_id = $1 AND invoice_id = $2 ORDER BY is_invoice_source DESC, created_at`,
      [tenantId, invoiceId],
    ),
    deps.db.query<{ round: number; check_key: string; result: string; review_reason: string | null; detail: unknown }>(
      `SELECT round, check_key, result, review_reason, detail FROM s2_invoice_checks
        WHERE tenant_id = $1 AND invoice_id = $2 AND round = (SELECT MAX(round) FROM s2_invoice_checks WHERE invoice_id = $2)
        ORDER BY created_at, check_key`,
      [tenantId, invoiceId],
    ),
    deps.db.query<{ event_type: string; actor_type: string; actor_id: string | null; reason: string | null; payload: { reasons?: string[] } | null; created_at: Date }>(
      'SELECT event_type, actor_type, actor_id, reason, payload, created_at FROM s2_invoice_events WHERE tenant_id = $1 AND invoice_id = $2 ORDER BY created_at',
      [tenantId, invoiceId],
    ),
    deps.db.query<{ mr_reference: string; matched_by: string; decided_by: string | null; status: string; overridden_checks: string[]; wo_snapshot: { property_label?: string; unit_reference?: string; assignee_ref?: string } }>(
      'SELECT mr_reference, matched_by, decided_by, status, overridden_checks, wo_snapshot FROM s2_invoice_matches WHERE tenant_id = $1 AND invoice_id = $2 ORDER BY created_at',
      [tenantId, invoiceId],
    ),
    deps.db.query<{ id: string; name: string }>('SELECT id, name FROM s2_vendors WHERE tenant_id = $1 AND is_active ORDER BY name', [tenantId]),
    openTaskOf(deps, invoiceId),
  ]);
  const proposed = (task?.proposed ?? {}) as { candidates?: Candidate[]; reasons?: string[] };
  const candidates = proposed.candidates ?? [];
  const source = documents.find((document) => document.is_invoice_source);
  const others = documents.filter((document) => !document.is_invoice_source);

  const decisionForms = task && canAct(auth)
    ? html`
<section>
  <h2>Decide</h2>
  <p>Open task: <strong>${task.reason}</strong>. Reasons: ${(proposed.reasons ?? invoice.review_reasons).join(', ') || '—'}</p>
  <form method="post" action="/ui/invoices/${invoice.id}/decision">
    <input type="hidden" name="decision" value="approve">
    <h3>Approve: match to a work order</h3>
    ${candidates.length > 0
      ? html`<label for="work_order_id">Completed work orders (not yet invoiced)</label>
        <select id="work_order_id" name="work_order_id"><option value="">— choose —</option>
        ${candidates.map((c) => html`<option value="${c.work_order_id}">${c.reference_code} · ${c.property ?? ''} ${c.unit ?? ''} · ${c.assignee ?? 'no assignee'}${c.vendor_matches ? ' · same vendor' : ''}</option>`)}
        </select>`
      : ''}
    <label for="mr_reference">or MR reference</label>
    <input id="mr_reference" name="mr_reference" placeholder="MR-2026-0417" value="${invoice.mr_reference ?? ''}">
    <p class="muted">Approving overrides the failed checks above; that is recorded with your name.</p>
    <button type="submit">Approve</button>
  </form>
  <form method="post" action="/ui/invoices/${invoice.id}/decision">
    <input type="hidden" name="decision" value="edit">
    <h3>Correct and check again</h3>
    <div class="row">
      <div><label for="vendor_id">Vendor</label><select id="vendor_id" name="vendor_id"><option value="">— keep —</option>
        ${vendors.map((v) => html`<option value="${v.id}"${v.id === invoice.vendor_id ? html` selected` : ''}>${v.name}</option>`)}</select></div>
      <div><label for="invoice_number">Invoice number</label><input id="invoice_number" name="invoice_number" value="${invoice.invoice_number ?? ''}"></div>
      <div><label for="invoice_date">Invoice date</label><input id="invoice_date" name="invoice_date" type="date" value="${invoice.invoice_date ?? ''}"></div>
      <div><label for="due_date">Due date</label><input id="due_date" name="due_date" type="date" value="${invoice.due_date ?? ''}"></div>
    </div>
    <div class="row">
      <div><label for="subtotal">Subtotal</label><input id="subtotal" name="subtotal" value="${invoice.subtotal_minor === null ? '' : formatMinor(Number(invoice.subtotal_minor), exponentOf(invoice.currency ?? 'USD'))}"></div>
      <div><label for="tax">Tax</label><input id="tax" name="tax" value="${invoice.tax_minor === null ? '' : formatMinor(Number(invoice.tax_minor), exponentOf(invoice.currency ?? 'USD'))}"></div>
      <div><label for="total">Total</label><input id="total" name="total" value="${invoice.total_minor === null ? '' : formatMinor(Number(invoice.total_minor), exponentOf(invoice.currency ?? 'USD'))}"></div>
      <div><label for="mr_reference_edit">MR reference</label><input id="mr_reference_edit" name="mr_reference" value="${invoice.mr_reference ?? ''}"></div>
    </div>
    <p class="muted">Amounts you type replace the ones read from the document as a set (subtotal, tax, total).</p>
    <button type="submit">Correct and check again</button>
  </form>
  <form method="post" action="/ui/invoices/${invoice.id}/decision">
    <input type="hidden" name="decision" value="reject">
    <h3>Reject</h3>
    <label for="reason_code">Reason</label>
    <select id="reason_code" name="reason_code">${REJECT_REASON_CODES.map((code) => html`<option value="${code}">${code}</option>`)}</select>
    <label for="duplicate_of">Original invoice id (only for "duplicate")</label>
    <input id="duplicate_of" name="duplicate_of" placeholder="s2inv_…">
    <label for="note">Note (required)</label>
    <textarea id="note" name="note" rows="2" cols="60"></textarea>
    <button type="submit">Reject</button>
  </form>
</section>`
    : '';

  const takeBack = invoice.status === 'matched' && canAct(auth)
    ? html`<section><h2>Take back before export</h2>
      <form method="post" action="/ui/invoices/${invoice.id}/reject-matched">
        <label for="reason_code_tb">Reason</label>
        <select id="reason_code_tb" name="reason_code">${REJECT_REASON_CODES.filter((c) => c !== 'duplicate').map((code) => html`<option value="${code}">${code}</option>`)}</select>
        <label for="note_tb">Note (required)</label><textarea id="note_tb" name="note" rows="2" cols="60"></textarea>
        <button type="submit">Reject and free the work order</button>
      </form></section>`
    : '';

  const body = html`
<p><a href="/ui/invoices">← Invoices</a></p>
<section>
  <table>
    <tr><th>Status</th><td>${invoice.status}${invoice.review_reasons.length > 0 ? html` <span class="muted">(${invoice.review_reasons.join(', ')})</span>` : ''}</td></tr>
    <tr><th>Vendor</th><td>${invoice.vendor_name ?? html`<span class="muted">not identified</span>`} <span class="muted">as written: ${invoice.vendor_name_raw ?? '—'}</span></td></tr>
    <tr><th>Sender</th><td>${invoice.sender_email ?? '—'}</td></tr>
    <tr><th>Invoice number</th><td>${invoice.invoice_number ?? '—'}</td></tr>
    <tr><th>Invoice date / due</th><td>${invoice.invoice_date ?? '—'} / ${invoice.due_date ?? '—'}</td></tr>
    <tr><th>Subtotal / tax / total</th><td>${amount(invoice.subtotal_minor, invoice.currency)} / ${amount(invoice.tax_minor, invoice.currency)} / <strong>${amount(invoice.total_minor, invoice.currency)}</strong> <span class="muted">(${invoice.amounts_source})</span></td></tr>
    <tr><th>MR reference</th><td>${invoice.mr_reference ?? '—'}</td></tr>
    ${invoice.duplicate_of ? html`<tr><th>Duplicate of</th><td><a href="/ui/invoices/${invoice.duplicate_of}">${invoice.duplicate_of}</a></td></tr>` : ''}
    ${invoice.rejected_reason_code ? html`<tr><th>Rejected</th><td>${invoice.rejected_reason_code}: ${invoice.rejected_note ?? ''}</td></tr>` : ''}
    ${invoice.export_batch_id ? html`<tr><th>Exported in</th><td><a href="/ui/invoices/exports/${invoice.export_batch_id}">${invoice.export_batch_id}</a></td></tr>` : ''}
  </table>
</section>
${matches.length > 0 ? html`<section><h2>Work order</h2><table><tr><th>MR</th><th>Property</th><th>Assignee</th><th>Matched by</th><th>Overridden checks</th><th>Status</th></tr>
  ${matches.map((m) => html`<tr><td>${m.mr_reference}</td><td>${m.wo_snapshot.property_label ?? ''} ${m.wo_snapshot.unit_reference ?? ''}</td><td>${m.wo_snapshot.assignee_ref ?? '—'}</td>
    <td>${m.matched_by}${m.decided_by ? ` (${m.decided_by})` : ''}</td><td>${m.overridden_checks.join(', ') || '—'}</td><td>${m.status}</td></tr>`)}</table></section>` : ''}
${decisionForms}
${takeBack}
<section>
  <h2>Checks${checks[0] ? ` (round ${checks[0].round})` : ''}</h2>
  ${checks.length === 0 ? html`<p class="muted">Not checked yet.</p>` : html`<table><tr><th>Check</th><th>Result</th><th>Reason</th><th>Detail</th></tr>
    ${checks.map((c) => html`<tr><td>${c.check_key}</td><td>${c.result === 'fail' ? html`<strong>fail</strong>` : c.result}</td><td>${c.review_reason ?? ''}</td>
      <td><span class="muted">${c.detail ? JSON.stringify(c.detail) : ''}</span></td></tr>`)}</table>`}
</section>
<section>
  <h2>Document</h2>
  <p>${source ? `${source.kind === 'pdf' ? `PDF ${source.filename ?? ''}` : 'Email body'} · text: ${source.text_status}${source.page_count ? ` · ${source.page_count} page(s)` : ''}` : '—'}</p>
  ${source?.text_status !== 'ok' ? html`<p class="error">The text could not be read by the system (${source?.text_status ?? 'unknown'}). Open the original email in the mailbox to read it.</p>` : ''}
  ${source?.extracted_text ? html`<pre>${source.extracted_text.slice(0, 20_000)}</pre>` : ''}
  ${others.length > 0 ? html`<p>Also attached, not read: ${others.map((o) => `${o.filename ?? '(unnamed)'} (${o.bytes ?? '?'} bytes)`).join(', ')}</p>` : ''}
</section>
<section>
  <h2>Timeline</h2>
  <table><tr><th>When</th><th>What</th><th>Who</th><th>Reason</th></tr>
  ${timeline.map((t) => html`<tr><td>${formatTime(t.created_at)}</td><td>${t.event_type}</td><td>${t.actor_type}${t.actor_id ? ` (${t.actor_id})` : ''}</td><td>${timelineReason(t)}</td></tr>`)}</table>
</section>`;
  sendHtml(response, outcome.status ?? 200, page({
    title: `Invoice ${invoice.invoice_number ?? invoice.id}`,
    body,
    operator: auth,
    notice: outcome.notice ?? null,
    error: outcome.error ?? null,
  }));
}

export function registerS2Ui(app: express.Express, deps: ServerDeps): void {
  app.get('/ui/invoices', (_request, response) => renderList(deps, response));

  app.post('/ui/invoices/export', async (_request, response) => {
    const result = await createExportBatch(deps, authOf(response));
    if (!result.ok) {
      await renderList(deps, response, { status: result.status, error: result.message });
      return;
    }
    await renderList(deps, response, { notice: `Batch ${result.batchId} created with ${result.count} invoice(s). Download it below.` });
  });

  app.get('/ui/invoices/exports/:batchId', async (request, response) => {
    const result = await exportCsv(deps, request.params.batchId.replace(/\.csv$/, ''));
    if (!result.ok) {
      await renderList(deps, response, { status: result.status, error: result.message });
      return;
    }
    response
      .status(200)
      .set({
        'content-type': 'text/csv; charset=utf-8',
        'content-disposition': `attachment; filename="${result.filename}"`,
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      })
      .send(result.csv);
  });

  app.get('/ui/invoices/:id', (request, response) => {
    const code = typeof request.query.notice === 'string' ? request.query.notice : '';
    return renderDetail(deps, response, request.params.id, { notice: NOTICES[code] ?? null });
  });

  app.post('/ui/invoices/:id/decision', async (request, response) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const decision = field(body, 'decision');
    const payload: Record<string, unknown> = {};
    // Each form sends only its own fields, so approving never applies a field typed by accident in another form.
    if (decision === 'approve') {
      const workOrder = field(body, 'work_order_id');
      const reference = field(body, 'mr_reference');
      if (workOrder) payload.work_order_id = workOrder;
      else if (reference) payload.mr_reference = reference;
    } else if (decision === 'reject') {
      for (const name of ['reason_code', 'note', 'duplicate_of']) {
        const value = field(body, name);
        if (value) payload[name] = value;
      }
    } else if (decision === 'edit') {
      const config = await loadS2Config(deps.db, deps.config.tenantId);
      for (const name of ['vendor_id', 'invoice_number', 'invoice_date', 'due_date', 'mr_reference']) {
        const value = field(body, name);
        if (value) payload[name] = value;
      }
      for (const name of ['subtotal', 'tax', 'total'] as const) {
        const value = field(body, name);
        if (!value) continue;
        const parsed = parseAmount(value, config.numberFormat, exponentOf(config.currency));
        if (!parsed.ok) {
          await renderDetail(deps, response, request.params.id, { status: 400, error: `${name}: "${value}" is not an amount (${parsed.reason})` });
          return;
        }
        payload[`${name}_minor`] = parsed.minor;
      }
    }
    const result = await decideInvoice(deps, authOf(response), request.params.id, { decision, payload });
    if (!result.ok) {
      await renderDetail(deps, response, request.params.id, { status: result.status, error: result.message });
      return;
    }
    response.redirect(303, `/ui/invoices/${encodeURIComponent(request.params.id)}?notice=decided`);
  });

  app.post('/ui/invoices/:id/reject-matched', async (request, response) => {
    const body = (request.body ?? {}) as Record<string, unknown>;
    const result = await rejectMatched(deps, authOf(response), request.params.id, {
      reasonCode: field(body, 'reason_code'),
      note: field(body, 'note'),
    });
    if (!result.ok) {
      await renderDetail(deps, response, request.params.id, { status: result.status, error: result.message });
      return;
    }
    response.redirect(303, `/ui/invoices/${encodeURIComponent(request.params.id)}?notice=rejected`);
  });
}
