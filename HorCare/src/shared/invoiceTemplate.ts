/**
 * How the A4 invoice (ใบแจ้งหนี้) looks: the property's own template (เรียกเก็บและรับเงิน → ใบแจ้งหนี้) and one bill's own
 * header (แก้ไขบิล → หัวใบแจ้งหนี้). Empty fields fall back — bill → template → the property's settings → built-in wording.
 * Pure: shared by the owner's screens, the tenant portal and tests.
 */

/** The header text of an invoice. Every field is optional; empty = the next level down. */
export interface InvoiceHeader {
  /** the big title, e.g. "ใบแจ้งหนี้ / ใบวางบิล" */
  title?: string;
  /** the small line under it, e.g. "INVOICE" */
  subtitle?: string;
  /** who the bill is from */
  issuer_name?: string;
  issuer_address?: string;
  issuer_phone?: string;
  /** เลขประจำตัวผู้เสียภาษี */
  tax_id?: string;
  /** a line of text under the header, e.g. "กรุณาชำระภายในวันที่ 5 ของทุกเดือน" */
  header_note?: string;
  /** the line at the very bottom of the page */
  footer?: string;
}

/** The property's invoice template: the header, plus what to show and in which colour. */
export interface InvoiceTemplate extends InvoiceHeader {
  /** the colour of the title, the header rule and the total, '#RRGGBB' */
  accent_color?: string;
  /** the role under the signature, e.g. "ผู้จัดการ" */
  signer_role?: string;
  show_logo?: boolean;
  show_meter?: boolean;
  show_amount_words?: boolean;
  show_payment?: boolean;
  show_signature?: boolean;
}

export const HEADER_LIMITS: Record<keyof InvoiceHeader, number> = {
  title: 60, subtitle: 60, issuer_name: 200, issuer_address: 500, issuer_phone: 100, tax_id: 30, header_note: 300, footer: 300,
};
const HEADER_KEYS = Object.keys(HEADER_LIMITS) as (keyof InvoiceHeader)[];
const SHOW_KEYS = ['show_logo', 'show_meter', 'show_amount_words', 'show_payment', 'show_signature'] as const;
export type InvoiceShowKey = (typeof SHOW_KEYS)[number];

export const DEFAULT_ACCENT = '#111827';
export const ACCENT_PRESETS = ['#111827', '#0A6CC2', '#0F4C81', '#15803D', '#E8740C', '#B42318', '#6250D6'];

const HEX = /^#[0-9a-f]{6}$/i;
const text = (v: unknown, max: number) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Only the header fields that were filled in, trimmed and cut to length. Undefined when nothing is left. */
export function cleanInvoiceHeader(raw: Partial<InvoiceHeader> | null | undefined): InvoiceHeader | undefined {
  const out: InvoiceHeader = {};
  for (const k of HEADER_KEYS) {
    const v = text(raw?.[k], HEADER_LIMITS[k]);
    if (v) out[k] = v;
  }
  return Object.keys(out).length ? out : undefined;
}

/** What is saved for the template: filled header fields, a valid colour, a role, and the switches that were turned off. */
export function cleanInvoiceTemplate(raw: Partial<InvoiceTemplate> | null | undefined): InvoiceTemplate | undefined {
  const out: InvoiceTemplate = { ...(cleanInvoiceHeader(raw) ?? {}) };
  const color = text(raw?.accent_color, 7);
  if (HEX.test(color) && color.toLowerCase() !== DEFAULT_ACCENT.toLowerCase()) out.accent_color = color.toUpperCase();
  const role = text(raw?.signer_role, 60);
  if (role) out.signer_role = role;
  for (const k of SHOW_KEYS) if (raw?.[k] === false) out[k] = false;
  return Object.keys(out).length ? out : undefined;
}

export interface InvoiceLayout {
  title?: string;
  subtitle?: string;
  issuer: { name?: string; address?: string; phone?: string; tax_id?: string };
  header_note?: string;
  footer?: string;
  accent: string;
  signer_role?: string;
  show: Record<InvoiceShowKey, boolean>;
}

/**
 * The invoice as it prints: the bill's own header first, then the template, then the property's details.
 * Title / subtitle / footer left undefined mean "the built-in wording in the tenant's language".
 */
export function resolveInvoiceLayout(
  template: InvoiceTemplate | null | undefined,
  billHeader: InvoiceHeader | null | undefined,
  issuer: { name?: string; address?: string; phone?: string } = {},
): InvoiceLayout {
  const bill = cleanInvoiceHeader(billHeader) ?? {};
  const tpl = cleanInvoiceTemplate(template) ?? {};
  const pick = (k: keyof InvoiceHeader) => bill[k] || tpl[k] || undefined;
  return {
    title: pick('title'),
    subtitle: pick('subtitle'),
    issuer: {
      name: pick('issuer_name') || issuer.name || undefined,
      address: pick('issuer_address') || issuer.address || undefined,
      phone: pick('issuer_phone') || issuer.phone || undefined,
      tax_id: pick('tax_id'),
    },
    header_note: pick('header_note'),
    footer: pick('footer'),
    accent: tpl.accent_color || DEFAULT_ACCENT,
    signer_role: tpl.signer_role,
    show: Object.fromEntries(SHOW_KEYS.map(k => [k, tpl[k] !== false])) as Record<InvoiceShowKey, boolean>,
  };
}
