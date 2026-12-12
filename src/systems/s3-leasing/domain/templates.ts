/**
 * The four emails S3 can send (design §9.1). Fixed text plus structured data:
 * the model writes nothing that is sent (rules §3.1). No greeting by name and
 * nothing taken from the prospect's email, so two people asking about the same
 * unit with the same data get the same email (rules §2.4). No promise of
 * availability, price, contact time or viewing (rules §3.6).
 */
export type TemplateKey = 'lead_ack_listing' | 'lead_ack_not_listed' | 'lead_ack_general' | 'maintenance_redirect';

export const LEAD_ACK_TEMPLATES: readonly TemplateKey[] = ['lead_ack_listing', 'lead_ack_not_listed', 'lead_ack_general'];

/** The facts of one listing as they were sent: stored with the inquiry (rules §1.4). */
export type ListingSnapshot = {
  listing_id: string;
  listing_code: string;
  label: string;
  unit_reference: string;
  address_line1: string | null;
  city: string | null;
  rent_minor: number;
  currency: string;
  available_from: string;
  imported_at: string;
};

export type TemplateData =
  | { key: 'lead_ack_listing'; leadCode: string; listing: ListingSnapshot }
  | { key: 'lead_ack_not_listed'; leadCode: string; importedAt: string }
  | { key: 'lead_ack_general'; leadCode: string }
  | { key: 'maintenance_redirect'; maintenanceAddress: string; emergencyPhone: string };

/** Which lead reply (design §9.1): facts only for exactly one listed unit with fresh data. */
export function chooseLeadTemplate(match: 'matched' | 'not_listed' | 'multiple' | 'none', fresh: boolean): 'lead_ack_listing' | 'lead_ack_not_listed' | 'lead_ack_general' {
  if (match === 'matched' && fresh) return 'lead_ack_listing';
  if (match === 'not_listed' && fresh) return 'lead_ack_not_listed';
  return 'lead_ack_general';
}

/** `245000`, `USD` -> `USD 2,450.00`: two decimals, thousands separated. */
export function formatMoney(minor: number, currency: string): string {
  const negative = minor < 0;
  const abs = Math.abs(Math.trunc(minor));
  const whole = Math.floor(abs / 100).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const cents = String(abs % 100).padStart(2, '0');
  return `${currency} ${negative ? '-' : ''}${whole}.${cents}`;
}

const MONTHS: Record<'en' | 'id', string[]> = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  id: ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'],
};

/** `2027-01-15` -> `15 Jan 2027`: a month name, never a number, so day and month cannot swap (S2's date_order lesson). */
export function formatDate(value: string | Date, locale: string = 'en'): string {
  const iso = typeof value === 'string' ? value.slice(0, 10) : value.toISOString().slice(0, 10);
  const [year, month, day] = iso.split('-').map(Number) as [number, number, number];
  const names = MONTHS[locale === 'id' ? 'id' : 'en'];
  return `${day} ${names[month - 1]} ${year}`;
}

function language(locale: string): 'en' | 'id' {
  return locale.toLowerCase().startsWith('id') ? 'id' : 'en';
}

export function renderTemplate(data: TemplateData, locale: string): { subject: string; text: string } {
  const lang = language(locale);
  const sign = lang === 'id' ? '\n-- \nTim leasing' : '\n-- \nLeasing team';
  switch (data.key) {
    case 'lead_ack_listing': {
      const l = data.listing;
      const unit = `${l.label} ${l.unit_reference}`;
      const address = [l.address_line1, l.city].filter(Boolean).join(', ');
      const lines =
        lang === 'id'
          ? [
              'Halo,',
              '',
              `Terima kasih atas pertanyaan Anda. Kode referensi Anda: ${data.leadCode}.`,
              '',
              `Unit: ${unit}${address ? `, ${address}` : ''}`,
              `Kode iklan: ${l.listing_code}`,
              `Harga sewa: ${formatMoney(l.rent_minor, l.currency)} per bulan`,
              `Tersedia mulai: ${formatDate(l.available_from, 'id')}`,
              `(per tanggal ${formatDate(l.imported_at, 'id')})`,
              '',
              'Harga dan ketersediaan dikonfirmasi oleh tim leasing kami. Tim kami akan menghubungi Anda.',
              '',
              `Bila membalas, mohon pertahankan kode ${data.leadCode} di subject.`,
            ]
          : [
              'Hello,',
              '',
              `Thank you for your enquiry. Your reference is ${data.leadCode}.`,
              '',
              `Unit: ${unit}${address ? `, ${address}` : ''}`,
              `Listing: ${l.listing_code}`,
              `Rent: ${formatMoney(l.rent_minor, l.currency)} per month`,
              `Available from: ${formatDate(l.available_from, 'en')}`,
              `(as of ${formatDate(l.imported_at, 'en')})`,
              '',
              'Rent and availability are confirmed by our leasing team. Our team will contact you.',
              '',
              `If you reply, please keep ${data.leadCode} in the subject.`,
            ];
      return {
        subject: lang === 'id' ? `[${data.leadCode}] Pertanyaan Anda tentang ${unit}` : `[${data.leadCode}] Your enquiry about ${unit}`,
        text: `${lines.join('\n')}${sign}`,
      };
    }
    case 'lead_ack_not_listed': {
      const lines =
        lang === 'id'
          ? [
              'Halo,',
              '',
              `Terima kasih atas pertanyaan Anda. Kode referensi Anda: ${data.leadCode}.`,
              '',
              `Unit ini saat ini tidak tercantum tersedia (per tanggal ${formatDate(data.importedAt, 'id')}). Tim kami akan menghubungi Anda.`,
              '',
              `Bila membalas, mohon pertahankan kode ${data.leadCode} di subject.`,
            ]
          : [
              'Hello,',
              '',
              `Thank you for your enquiry. Your reference is ${data.leadCode}.`,
              '',
              `This unit is not currently listed as available (as of ${formatDate(data.importedAt, 'en')}). Our team will contact you.`,
              '',
              `If you reply, please keep ${data.leadCode} in the subject.`,
            ];
      return {
        subject: lang === 'id' ? `[${data.leadCode}] Pertanyaan Anda sudah kami terima` : `[${data.leadCode}] We received your enquiry`,
        text: `${lines.join('\n')}${sign}`,
      };
    }
    case 'lead_ack_general': {
      const lines =
        lang === 'id'
          ? [
              'Halo,',
              '',
              `Email Anda sudah kami terima. Kode referensi Anda: ${data.leadCode}.`,
              'Tim kami akan menghubungi Anda.',
              '',
              `Bila membalas, mohon pertahankan kode ${data.leadCode} di subject.`,
            ]
          : [
              'Hello,',
              '',
              `We have received your email. Your reference is ${data.leadCode}.`,
              'Our team will contact you.',
              '',
              `If you reply, please keep ${data.leadCode} in the subject.`,
            ];
      return {
        subject: lang === 'id' ? `[${data.leadCode}] Pertanyaan Anda sudah kami terima` : `[${data.leadCode}] We received your enquiry`,
        text: `${lines.join('\n')}${sign}`,
      };
    }
    case 'maintenance_redirect': {
      const lines =
        lang === 'id'
          ? [
              'Halo,',
              '',
              'Alamat ini untuk pertanyaan sewa.',
              `Untuk perbaikan, kirim email ke ${data.maintenanceAddress}.`,
              `Untuk keadaan darurat, telepon ${data.emergencyPhone}.`,
            ]
          : [
              'Hello,',
              '',
              'This address is for rental enquiries.',
              `For repairs, please email ${data.maintenanceAddress}.`,
              `For emergencies, call ${data.emergencyPhone}.`,
            ];
      return {
        subject: lang === 'id' ? 'Laporan perbaikan dikirim ke alamat lain' : 'Repair requests go to a different address',
        text: `${lines.join('\n')}${sign}`,
      };
    }
  }
}
