import type { IssueCategory, Urgency } from './extraction-schema.ts';

export const TEMPLATE_KEYS = [
  'request_ack',
  'needs_info',
  'coordinator_alert',
  'emergency_alert',
] as const;

export type TemplateKey = (typeof TEMPLATE_KEYS)[number];

export type TemplateData = {
  referenceCode: string;
  category: IssueCategory;
  urgency: Urgency;
  summary: string;
  propertyLabel?: string | null;
  unitReference?: string | null;
  questions?: string[];
  reasons?: string[];
  queueUrl?: string | null;
  receivedAt?: Date | null;
};

export type RenderedMessage = { subject: string; text: string };

type Copy = (data: TemplateData) => RenderedMessage;

const CATEGORY_LABEL: Record<IssueCategory, string> = {
  plumbing: 'plumbing',
  electrical: 'electrical',
  hvac: 'air conditioning / heating',
  appliance: 'appliance',
  structural: 'structural',
  pest: 'pest control',
  safety: 'safety',
  cleaning: 'cleaning',
  other: 'general maintenance',
};

function location(data: TemplateData): string {
  const parts = [data.propertyLabel, data.unitReference ? `unit ${data.unitReference}` : null].filter(Boolean);
  return parts.length > 0 ? parts.join(', ') : 'the property';
}

const EN: Record<TemplateKey, Copy> = {
  request_ack: (data) => ({
    subject: `[${data.referenceCode}] We received your maintenance request`,
    text: [
      `Hello,`,
      ``,
      `We received your maintenance request and logged it as ${data.referenceCode}.`,
      ``,
      `Problem: ${data.summary}`,
      `Category: ${CATEGORY_LABEL[data.category]}`,
      `Priority: ${data.urgency}`,
      ``,
      `A coordinator will review it and contact you about the next step.`,
      `Please reply to this email and keep the reference ${data.referenceCode} in the subject line.`,
      ``,
      `This is an automated message.`,
    ].join('\n'),
  }),
  needs_info: (data) => ({
    subject: `[${data.referenceCode}] A few details we still need`,
    text: [
      `Hello,`,
      ``,
      `Thank you for your request (${data.referenceCode}). Before we can send someone, we need:`,
      ``,
      ...(data.questions ?? []).map((question) => `- ${question}`),
      ``,
      `Please reply to this email. Your reference number is ${data.referenceCode}.`,
      ``,
      `This is an automated message.`,
    ].join('\n'),
  }),
  coordinator_alert: (data) => ({
    subject: `[${data.referenceCode}] New maintenance request (${data.urgency})`,
    text: [
      `A new maintenance request needs review.`,
      ``,
      `Reference: ${data.referenceCode}`,
      `Location: ${location(data)}`,
      `Category: ${CATEGORY_LABEL[data.category]}`,
      `Priority: ${data.urgency}`,
      `Summary: ${data.summary}`,
      ...(data.reasons && data.reasons.length > 0 ? [`Why this was flagged: ${data.reasons.join(', ')}`] : []),
      ``,
      data.queueUrl ? `Queue: ${data.queueUrl}` : `Open the internal queue to act on it.`,
    ].join('\n'),
  }),
  emergency_alert: (data) => ({
    subject: `[${data.referenceCode}] EMERGENCY maintenance request`,
    text: [
      `An emergency maintenance request was received.`,
      ``,
      `Reference: ${data.referenceCode}`,
      `Location: ${location(data)}`,
      `Problem: ${data.summary}`,
      `Received: ${(data.receivedAt ?? new Date()).toISOString()}`,
      ``,
      `Do not wait for triage. Contact the reporter and dispatch a technician.`,
    ].join('\n'),
  }),
};

const ID: Record<TemplateKey, Copy> = {
  request_ack: (data) => ({
    subject: `[${data.referenceCode}] Permintaan perbaikan Anda sudah kami terima`,
    text: [
      `Halo,`,
      ``,
      `Permintaan perbaikan Anda sudah kami catat dengan nomor ${data.referenceCode}.`,
      ``,
      `Masalah: ${data.summary}`,
      `Kategori: ${CATEGORY_LABEL[data.category]}`,
      `Prioritas: ${data.urgency}`,
      ``,
      `Coordinator akan meninjau dan menghubungi Anda untuk langkah berikutnya.`,
      `Mohon balas email ini dan sertakan nomor ${data.referenceCode}.`,
      ``,
      `Ini pesan otomatis.`,
    ].join('\n'),
  }),
  needs_info: (data) => ({
    subject: `[${data.referenceCode}] Beberapa detail masih kami butuhkan`,
    text: [
      `Halo,`,
      ``,
      `Terima kasih atas permintaan Anda (${data.referenceCode}). Sebelum kami kirim teknisi, kami perlu:`,
      ``,
      ...(data.questions ?? []).map((question) => `- ${question}`),
      ``,
      `Mohon balas email ini dengan nomor referensi ${data.referenceCode}.`,
      ``,
      `Ini pesan otomatis.`,
    ].join('\n'),
  }),
  coordinator_alert: (data) => ({
    subject: `[${data.referenceCode}] Permintaan perbaikan baru (${data.urgency})`,
    text: [
      `Ada permintaan perbaikan baru yang perlu ditinjau.`,
      ``,
      `Referensi: ${data.referenceCode}`,
      `Lokasi: ${location(data)}`,
      `Kategori: ${CATEGORY_LABEL[data.category]}`,
      `Prioritas: ${data.urgency}`,
      `Ringkasan: ${data.summary}`,
      ...(data.reasons && data.reasons.length > 0 ? [`Alasan eskalasi: ${data.reasons.join(', ')}`] : []),
      ``,
      data.queueUrl ? `Antrean: ${data.queueUrl}` : `Buka antrean internal untuk menindaklanjuti.`,
    ].join('\n'),
  }),
  emergency_alert: (data) => ({
    subject: `[${data.referenceCode}] DARURAT — permintaan perbaikan`,
    text: [
      `Permintaan perbaikan darurat diterima.`,
      ``,
      `Referensi: ${data.referenceCode}`,
      `Lokasi: ${location(data)}`,
      `Masalah: ${data.summary}`,
      `Diterima: ${(data.receivedAt ?? new Date()).toISOString()}`,
      ``,
      `Jangan menunggu triage. Hubungi pelapor dan kirim teknisi.`,
    ].join('\n'),
  }),
};

/** Templates only. A model never writes a message to a reporter (design §7). */
export function renderTemplate(key: TemplateKey, data: TemplateData, locale: string): RenderedMessage {
  const copy = locale.toLowerCase().startsWith('id') ? ID : EN;
  return copy[key](data);
}
