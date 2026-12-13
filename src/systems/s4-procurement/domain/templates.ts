/**
 * The five emails S4 sends to vendors (design §7). Fixed text plus structured
 * data: the model writes nothing that is sent (rules §4.3). The only free text
 * is the scope of work staff wrote. A request for quotes never carries the unit
 * number, a tenant's words or another vendor's name or price (rules §4.5–§4.6);
 * a purchase order carries the unit, because the vendor needs access.
 */
import { exponentOf } from '../../../shared/money.ts';

export type TemplateKey = 'rfq_invite' | 'rfq_reminder' | 'po_issue' | 'po_cancel' | 'rfq_closed';

export type OfficeContactData = { name: string; phone: string; email: string };

/** Property as staff saw it when the request was drafted (schema §2 `property_snapshot`). */
export type PropertySnapshot = { label: string; address_line1: string | null; city: string | null; unit_reference: string | null };

export type TemplateData =
  | {
      key: 'rfq_invite';
      code: string;
      scope: string;
      property: PropertySnapshot | null;
      deadlineAt: Date;
      timeZone: string;
      replyAddress: string;
      office: OfficeContactData;
    }
  | { key: 'rfq_reminder'; code: string; deadlineAt: Date; timeZone: string; replyAddress: string; office: OfficeContactData }
  | {
      key: 'po_issue';
      poCode: string;
      code: string;
      requestReference: string;
      scope: string;
      property: PropertySnapshot | null;
      amountMinor: number;
      currency: string;
      taxBasis: 'included' | 'not_applicable';
      startDate: string | null;
      replyAddress: string;
      office: OfficeContactData;
    }
  | { key: 'po_cancel'; poCode: string; code: string; replyAddress: string; office: OfficeContactData }
  | { key: 'rfq_closed'; code: string; replyAddress: string; office: OfficeContactData };

/** `125000`, `USD` -> `USD 1,250.00`: the currency's decimals, thousands separated (design §7). */
export function formatMoney(minor: number, currency: string): string {
  const exponent = exponentOf(currency);
  const negative = minor < 0;
  const digits = String(Math.abs(Math.trunc(minor))).padStart(exponent + 1, '0');
  const whole = (exponent === 0 ? digits : digits.slice(0, -exponent)).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const fraction = exponent === 0 ? '' : `.${digits.slice(-exponent)}`;
  return `${currency} ${negative ? '-' : ''}${whole}${fraction}`;
}

const MONTHS: Record<'en' | 'id', string[]> = {
  en: ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  id: ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'],
};

function language(locale: string): 'en' | 'id' {
  return locale.toLowerCase().startsWith('id') ? 'id' : 'en';
}

/** `2026-12-18` -> `18 Dec 2026`: a month name, never a number, so day and month cannot swap. */
export function formatDate(value: string, locale: string = 'en'): string {
  const [year, month, day] = value.slice(0, 10).split('-').map(Number) as [number, number, number];
  return `${day} ${MONTHS[language(locale)][month - 1]} ${year}`;
}

/** A deadline in the tenant's time zone, with the zone named: `18 Dec 2026, 17:00 (Australia/Sydney)`. */
export function formatDeadline(at: Date, timeZone: string, locale: string = 'en'): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(at)
      .map((part) => [part.type, part.value]),
  );
  return `${formatDate(`${parts.year}-${parts.month}-${parts.day}`, locale)}, ${parts.hour}:${parts.minute} (${timeZone})`;
}

function propertyLines(property: PropertySnapshot | null, withUnit: boolean, lang: 'en' | 'id'): string[] {
  if (!property) return [lang === 'id' ? 'Lokasi: akan dikabari kantor kami' : 'Location: our office will tell you'];
  const place = [withUnit && property.unit_reference ? `${property.label}, unit ${property.unit_reference}` : property.label, property.address_line1, property.city]
    .filter(Boolean)
    .join(', ');
  return [`${lang === 'id' ? 'Lokasi' : 'Location'}: ${place}`];
}

function officeLines(office: OfficeContactData, lang: 'en' | 'id'): string[] {
  return [lang === 'id' ? `Kontak kantor: ${office.name}, ${office.phone}, ${office.email}` : `Office contact: ${office.name}, ${office.phone}, ${office.email}`];
}

function replyLine(code: string, replyAddress: string, lang: 'en' | 'id'): string {
  return lang === 'id'
    ? `Mohon balas email ini (ke ${replyAddress}) dan pertahankan kode ${code} di subject.`
    : `Please reply to this email (to ${replyAddress}) and keep ${code} in the subject.`;
}

const indent = (text: string): string[] => text.split(/\r?\n/).map((line) => `  ${line}`);

export function renderTemplate(data: TemplateData, locale: string): { subject: string; text: string } {
  const lang = language(locale);
  const sign = lang === 'id' ? '\n-- \nTim pengadaan' : '\n-- \nProcurement team';
  switch (data.key) {
    case 'rfq_invite': {
      const deadline = formatDeadline(data.deadlineAt, data.timeZone, locale);
      const lines =
        lang === 'id'
          ? [
              'Halo,',
              '',
              `Kami meminta penawaran harga untuk pekerjaan berikut. Kode Anda: ${data.code}.`,
              '',
              'Rincian pekerjaan:',
              ...indent(data.scope.trim()),
              '',
              ...propertyLines(data.property, false, lang),
              `Batas penawaran: ${deadline}`,
              '',
              'Mohon tuliskan di balasan Anda:',
              '  - total harga, dan apakah sudah termasuk pajak',
              '  - tanggal paling cepat Anda bisa mulai',
              '  - sampai kapan harga ini berlaku',
              '',
              'Ini permintaan harga, bukan pesanan. Pesanan hanya dikirim sebagai PO bernomor.',
              '',
              replyLine(data.code, data.replyAddress, lang),
              ...officeLines(data.office, lang),
            ]
          : [
              'Hello,',
              '',
              `We are requesting a quote for the work below. Your code: ${data.code}.`,
              '',
              'Scope of work:',
              ...indent(data.scope.trim()),
              '',
              ...propertyLines(data.property, false, lang),
              `Quote deadline: ${deadline}`,
              '',
              'Please state in your reply:',
              '  - the total price, and whether it includes tax',
              '  - the earliest date you can start',
              '  - how long the price is valid',
              '',
              'This is a request for a quote, not an order. Orders are only sent as a numbered purchase order.',
              '',
              replyLine(data.code, data.replyAddress, lang),
              ...officeLines(data.office, lang),
            ];
      return { subject: lang === 'id' ? `[${data.code}] Permintaan penawaran harga` : `[${data.code}] Request for quote`, text: `${lines.join('\n')}${sign}` };
    }
    case 'rfq_reminder': {
      const deadline = formatDeadline(data.deadlineAt, data.timeZone, locale);
      const lines =
        lang === 'id'
          ? [
              'Halo,',
              '',
              `Pengingat: batas penawaran untuk ${data.code} adalah ${deadline}.`,
              'Abaikan email ini bila Anda sudah mengirim penawaran atau sudah menjawab.',
              '',
              replyLine(data.code, data.replyAddress, lang),
              ...officeLines(data.office, lang),
            ]
          : [
              'Hello,',
              '',
              `A reminder: the quote deadline for ${data.code} is ${deadline}.`,
              'Please ignore this email if you have already sent a quote or replied.',
              '',
              replyLine(data.code, data.replyAddress, lang),
              ...officeLines(data.office, lang),
            ];
      return { subject: lang === 'id' ? `[${data.code}] Pengingat batas penawaran` : `[${data.code}] Quote deadline reminder`, text: `${lines.join('\n')}${sign}` };
    }
    case 'po_issue': {
      const amount = formatMoney(data.amountMinor, data.currency);
      const taxNote =
        data.taxBasis === 'included'
          ? lang === 'id' ? 'termasuk pajak' : 'including tax'
          : lang === 'id' ? 'tanpa pajak (vendor tidak memungut pajak)' : 'no tax charged';
      const lines =
        lang === 'id'
          ? [
              'Halo,',
              '',
              `Ini pesanan resmi kami: ${data.poCode} (penawaran ${data.code}, permintaan ${data.requestReference}).`,
              '',
              'Rincian pekerjaan:',
              ...indent(data.scope.trim()),
              '',
              ...propertyLines(data.property, true, lang),
              `Jumlah: ${amount}, ${taxNote}`,
              ...(data.startDate ? [`Tanggal mulai yang disepakati: ${formatDate(data.startDate, locale)}`] : []),
              '',
              'Mohon balas email ini: apakah Anda menerima atau menolak pesanan ini.',
              `Tuliskan ${data.requestReference} dan ${data.poCode} di invoice Anda.`,
              'Satu nomor PO berarti satu pesanan.',
              '',
              replyLine(data.poCode, data.replyAddress, lang),
              ...officeLines(data.office, lang),
              'Hubungi kantor untuk akses ke lokasi.',
            ]
          : [
              'Hello,',
              '',
              `This is our purchase order ${data.poCode} (quote ${data.code}, request ${data.requestReference}).`,
              '',
              'Scope of work:',
              ...indent(data.scope.trim()),
              '',
              ...propertyLines(data.property, true, lang),
              `Amount: ${amount}, ${taxNote}`,
              ...(data.startDate ? [`Agreed start date: ${formatDate(data.startDate, locale)}`] : []),
              '',
              'Please reply to this email: do you accept or decline this order?',
              `Please write ${data.requestReference} and ${data.poCode} on your invoice.`,
              'One PO number means one order.',
              '',
              replyLine(data.poCode, data.replyAddress, lang),
              ...officeLines(data.office, lang),
              'Contact the office for access to the site.',
            ];
      return { subject: lang === 'id' ? `[${data.poCode}] Pesanan pekerjaan` : `[${data.poCode}] Purchase order`, text: `${lines.join('\n')}${sign}` };
    }
    case 'po_cancel': {
      const lines =
        lang === 'id'
          ? ['Halo,', '', `Pesanan ${data.poCode} (${data.code}) dibatalkan. Mohon tidak mengerjakannya.`, '', ...officeLines(data.office, lang)]
          : ['Hello,', '', `Purchase order ${data.poCode} (${data.code}) is cancelled. Please do not carry out this work.`, '', ...officeLines(data.office, lang)];
      return { subject: lang === 'id' ? `[${data.poCode}] Pesanan dibatalkan` : `[${data.poCode}] Purchase order cancelled`, text: `${lines.join('\n')}${sign}` };
    }
    case 'rfq_closed': {
      const lines =
        lang === 'id'
          ? ['Halo,', '', `Permintaan penawaran ${data.code} sudah ditutup. Terima kasih atas waktu Anda.`, '', ...officeLines(data.office, lang)]
          : ['Hello,', '', `The request for quote ${data.code} is now closed. Thank you for your time.`, '', ...officeLines(data.office, lang)];
      return { subject: lang === 'id' ? `[${data.code}] Permintaan ditutup` : `[${data.code}] Request closed`, text: `${lines.join('\n')}${sign}` };
    }
  }
}
