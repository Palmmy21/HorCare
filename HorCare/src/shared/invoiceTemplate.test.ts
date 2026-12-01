import { describe, expect, it } from 'vitest';
import { cleanInvoiceHeader, cleanInvoiceTemplate, resolveInvoiceLayout, DEFAULT_ACCENT } from './invoiceTemplate';

describe('cleanInvoiceHeader', () => {
  it('keeps only filled fields, trimmed and cut to length', () => {
    expect(cleanInvoiceHeader({ title: '  ใบวางบิล ', subtitle: '   ', footer: 'x'.repeat(400) }))
      .toEqual({ title: 'ใบวางบิล', footer: 'x'.repeat(300) });
  });
  it('is undefined when nothing is left', () => {
    expect(cleanInvoiceHeader({ title: ' ' })).toBeUndefined();
    expect(cleanInvoiceHeader(null)).toBeUndefined();
  });
  it('ignores fields that are not text', () => {
    expect(cleanInvoiceHeader({ title: 5 as unknown as string, tax_id: '0105' })).toEqual({ tax_id: '0105' });
  });
});

describe('cleanInvoiceTemplate', () => {
  it('saves a valid colour (not the default) and only switches turned off', () => {
    expect(cleanInvoiceTemplate({ accent_color: '#0a6cc2', show_qr: true, show_logo: false, show_meter: true } as never))
      .toEqual({ accent_color: '#0A6CC2', show_logo: false });
  });
  it('drops a bad colour and the default one', () => {
    expect(cleanInvoiceTemplate({ accent_color: 'red' })).toBeUndefined();
    expect(cleanInvoiceTemplate({ accent_color: DEFAULT_ACCENT })).toBeUndefined();
  });
});

describe('resolveInvoiceLayout', () => {
  const issuer = { name: 'หอพักสุขใจ', address: '1 ถ.สุขุมวิท', phone: '081' };

  it('uses the property details and built-in wording when nothing is customised', () => {
    const l = resolveInvoiceLayout(undefined, undefined, issuer);
    expect(l.title).toBeUndefined();
    expect(l.footer).toBeUndefined();
    expect(l.issuer).toEqual({ name: 'หอพักสุขใจ', address: '1 ถ.สุขุมวิท', phone: '081', tax_id: undefined });
    expect(l.accent).toBe(DEFAULT_ACCENT);
    expect(Object.values(l.show).every(Boolean)).toBe(true);
  });

  it('the template overrides the property, the bill overrides the template, field by field', () => {
    const l = resolveInvoiceLayout(
      { title: 'ใบแจ้งค่าเช่า', issuer_name: 'บริษัท สุขใจ จำกัด', tax_id: '0105555000001', footer: 'ขอบคุณ', show_signature: false, accent_color: '#15803D' },
      { title: 'ใบแจ้งหนี้ (แก้ไข)', issuer_address: 'สาขา 2' },
      issuer,
    );
    expect(l.title).toBe('ใบแจ้งหนี้ (แก้ไข)');
    expect(l.issuer).toEqual({ name: 'บริษัท สุขใจ จำกัด', address: 'สาขา 2', phone: '081', tax_id: '0105555000001' });
    expect(l.footer).toBe('ขอบคุณ');
    expect(l.accent).toBe('#15803D');
    expect(l.show.show_signature).toBe(false);
    expect(l.show.show_payment).toBe(true);
  });

  it('a blank bill field does not wipe the template', () => {
    expect(resolveInvoiceLayout({ subtitle: 'BILL' }, { subtitle: '  ' }).subtitle).toBe('BILL');
  });
});
