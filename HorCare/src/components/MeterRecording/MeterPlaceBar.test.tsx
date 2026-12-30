import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import MeterPlaceBar from './MeterPlaceBar';
import { staffPortalUrl } from '../../shared/staffPortal';

describe('the property named on the meter page', () => {
  it('shows the name, and a way to change it only for someone at several properties', () => {
    const one = renderToStaticMarkup(<MeterPlaceBar name="หลังโกดัง" />);
    expect(one).toContain('หลังโกดัง');
    expect(one).not.toContain('เปลี่ยนหอ');
    const many = renderToStaticMarkup(<MeterPlaceBar name="หลังโกดัง" changeUrl={staffPortalUrl('tok_en-1', 'meter')} />);
    expect(many).toContain('เปลี่ยนหอ');
    expect(many).toContain('/?sp=tok_en-1&amp;go=meter');
  });

  it('takes no room while the name is not known', () => {
    expect(renderToStaticMarkup(<MeterPlaceBar name="" />)).toBe('');
  });
});
