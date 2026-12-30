// Was the room lived in during the month being recorded? A real tenant's bill must never be dropped silently, and an empty
// room must never be billed silently.
import { describe, expect, it } from 'vitest';
import { cardVacancy, decideTenancy, keepsTenants, monthTenancy, type MonthTenancyInput } from './monthTenancy';
import { contractOccupancy } from './roomOccupancy';

const TODAY = '2026-12-30';
const M = '2026-12';
const of = (input: Partial<MonthTenancyInput>, month = M, today = TODAY) => monthTenancy({ room: {}, ...input }, month, today);
const lease = (over: object) => ({ id: 'l1', status: 'active', start_date: '2026-01-01', end_date: '2027-01-01', ended_on: null, ...over });

describe('from the tenant profile', () => {
    it('an imported room with a name and no dates has a tenant', () => {
        expect(of({ profile: { full_name: 'ก' } })).toEqual({ state: 'tenant', why: 'tenant' });
    });
    it('no profile, or one nobody filled in, says nothing', () => {
        expect(of({}).state).toBe('none');
        expect(of({ profile: { full_name: ' ' } }).state).toBe('none');
    });
    it('gone before the month: empty. Gone during it: asked. Stayed to the last day, or not gone yet: tenant', () => {
        const p = (expected_move_out: string) => ({ profile: { full_name: 'ก', move_in_date: '2026-01-05', expected_move_out } });
        expect(of(p('2026-11-30'))).toEqual({ state: 'vacant', why: 'moved_out' });
        expect(of(p('2026-12-01'))).toEqual({ state: 'ask', why: 'left_this_month' });
        expect(of(p('2026-12-15')).state).toBe('ask');
        expect(of(p('2026-12-31')).state).toBe('tenant');
        expect(of(p('2026-12-28'), M, '2026-12-20').state).toBe('tenant');
        expect(of(p('2027-02-01')).state).toBe('tenant');
    });
    it('the month decides, not today: the same room in the months before and after the tenant left', () => {
        const i = { profile: { full_name: 'ก', move_in_date: '2026-01-05', expected_move_out: '2026-11-30' } };
        expect(of(i, '2026-11').state).toBe('tenant');
        expect(of(i, '2026-10').state).toBe('tenant');
        expect(of(i, '2026-12').state).toBe('vacant');
    });
    it('a tenant who only plans to leave before a month recorded ahead is asked about', () => {
        expect(of({ profile: { full_name: 'ก', expected_move_out: '2026-12-31' } }, '2027-01')).toEqual({ state: 'ask', why: 'moved_out' });
    });
    it('moving in after the month: empty. During it and here already: tenant. During it, not here yet: asked', () => {
        const p = (move_in_date: string) => ({ profile: { full_name: 'ก', move_in_date } });
        expect(of(p('2027-01-03'))).toEqual({ state: 'vacant', why: 'arrives_later' });
        expect(of(p('2026-12-20')).state).toBe('tenant');
        expect(of(p('2027-01-03'), '2027-01')).toEqual({ state: 'ask', why: 'arrives_this_month' });
    });
    it('an ended contract without a move-out date still has its tenant', () => {
        expect(of({ profile: { full_name: 'ก', move_in_date: '2025-01-01', contract_end_date: '2026-06-30' } }).state).toBe('tenant');
    });
    it('a contract waiting to be signed is asked about', () => {
        expect(of({ profile: { full_name: 'ก', signed_contract: { id: 'c', status: 'pending_lessee' } } })).toEqual({ state: 'ask', why: 'contract_waiting' });
    });
});

describe('from the leasing module', () => {
    it('active: tenant, also past its end date', () => {
        expect(of({ leases: [lease({ end_date: '2026-10-31' })] }).state).toBe('tenant');
    });
    it('ended before / during / after the month', () => {
        expect(of({ leases: [lease({ status: 'ended', ended_on: '2026-11-30' })] })).toEqual({ state: 'vacant', why: 'moved_out' });
        expect(of({ leases: [lease({ status: 'terminated', ended_on: '2026-12-10' })] })).toEqual({ state: 'ask', why: 'left_this_month' });
        expect(of({ leases: [lease({ status: 'ended', ended_on: '2026-12-31' })] }).state).toBe('tenant');
    });
    it('one tenant left during the month and the next arrives after it: still asked, not called empty', () => {
        const leases = [lease({ status: 'scheduled', id: 'l2', start_date: '2027-01-05' }), lease({ status: 'ended', ended_on: '2026-12-10' })];
        expect(of({ leases })).toEqual({ state: 'ask', why: 'left_this_month' });
    });
    it('a reservation is not a tenant', () => {
        expect(of({ reservations: [{ status: 'active', reserved_until: '2027-01-10' }] })).toEqual({ state: 'vacant', why: 'reserved' });
    });
});

describe('what people set by hand', () => {
    const override = (status: 'occupied' | 'vacant', set_at: string, profile?: MonthTenancyInput['profile']) => ({
        profile, room: { status_override: { status, reason: 'x', set_at, contract_key: contractOccupancy({ profile }, TODAY).key } },
    });
    it('marked occupied: tenant', () => {
        expect(of(override('occupied', '2026-12-01T00:00:00Z')).state).toBe('tenant');
    });
    it('marked empty over a tenant on file: asked in that month, empty in the next, untouched before', () => {
        const i = override('vacant', '2026-12-10T00:00:00Z', { full_name: 'ก', move_in_date: '2026-01-01' });
        expect(of(i, '2026-12').state).toBe('ask');
        expect(of(i, '2027-01').state).toBe('vacant');
        expect(of(i, '2026-11').state).toBe('tenant');
    });
    it('an override made against another contract no longer counts', () => {
        const i = { profile: { full_name: 'ก' }, room: { status_override: { status: 'vacant' as const, reason: 'x', set_at: '2026-11-01T00:00:00Z', contract_key: 'none' } } };
        expect(of(i).state).toBe('tenant');
    });
    it('the status given when rooms were created in bulk counts only with nothing else on file', () => {
        expect(of({ room: { room_status: 'occupied' } }).state).toBe('tenant');
        expect(of({ room: { room_status: 'vacant' } }).state).toBe('vacant');
        expect(of({ room: { room_status: 'reserved' } }).state).toBe('ask');
        expect(of({ room: { room_status: 'vacant' }, profile: { full_name: 'ก' } }).state).toBe('tenant');
    });
    it('a room on LINE is never silently empty', () => {
        expect(of({ room: { line_user_id: 'U1' } })).toEqual({ state: 'tenant', why: 'line' });
        expect(of({ room: { line_user_id: 'U1', room_status: 'vacant' } })).toEqual({ state: 'ask', why: 'line' });
    });
});

describe('decideTenancy: with last month', () => {
    const none = { state: 'none', why: 'none' } as const;
    const bill = { is_saved: true }, reading = { is_saved: false };
    it('nothing on file in a branch that records its tenants: asked, whether last month was billed or not', () => {
        expect(decideTenancy(none, { keepsTenants: true }).mode).toBe('ask');
        expect(decideTenancy(none, { keepsTenants: true, previous: bill }).mode).toBe('ask');
    });
    it('an empty room stays empty until a tenant is on file', () => {
        expect(decideTenancy(none, { keepsTenants: true, previous: reading })).toMatchObject({ mode: 'vacant', why: 'as_last_month' });
        expect(decideTenancy({ state: 'tenant', why: 'tenant' }, { keepsTenants: true, previous: reading })).toMatchObject({ mode: 'tenant', firm: true });
    });
    it('a branch that records no tenants is billed as before, and may still mark a room empty', () => {
        expect(decideTenancy(none, { keepsTenants: false, previous: bill })).toMatchObject({ mode: 'tenant', firm: false });
        expect(decideTenancy(none, { keepsTenants: false })).toMatchObject({ mode: 'tenant', firm: false });
    });
    it('billed last month and only a later arrival on file: someone may have left, so it is asked', () => {
        expect(decideTenancy({ state: 'vacant', why: 'arrives_later' }, { keepsTenants: true, previous: bill }).mode).toBe('ask');
        expect(decideTenancy({ state: 'vacant', why: 'moved_out' }, { keepsTenants: true, previous: bill }).mode).toBe('vacant');
    });
    it('not checked: asked', () => {
        expect(decideTenancy(undefined, { keepsTenants: true }).mode).toBe('ask');
    });
    it('LINE alone does not mean the branch records its tenants', () => {
        expect(keepsTenants([none, { state: 'tenant', why: 'line' }])).toBe(false);
        expect(keepsTenants([none, { state: 'tenant', why: 'tenant' }])).toBe(true);
    });
});

describe('cardVacancy: what the meter page does with one room', () => {
    const none = { state: 'none', why: 'none' } as const, tenant = { state: 'tenant', why: 'tenant' } as const;
    const base = { applies: true, status: 'ready' as const, keepsTenants: true };
    const bill = { is_saved: true }, reading = { is_saved: false };
    it('a room with a tenant is billed, with no way to call it empty here', () => {
        expect(cardVacancy({ ...base, tenancy: tenant })).toMatchObject({ mode: 'tenant', canSwitch: false });
    });
    it('nothing on file: asked, then does what was answered', () => {
        expect(cardVacancy({ ...base, tenancy: none })?.mode).toBe('ask');
        expect(cardVacancy({ ...base, tenancy: none, answer: 'vacant' })).toMatchObject({ mode: 'vacant', canSwitch: true });
        expect(cardVacancy({ ...base, tenancy: none, answer: 'tenant' })).toMatchObject({ mode: 'tenant', canSwitch: true });
    });
    it('a room already billed stays billed whatever is on file', () => {
        expect(cardVacancy({ ...base, tenancy: none, existing: bill, answer: 'vacant' })).toMatchObject({ billed: true, canSwitch: false });
    });
    it('a reading stays a reading; when a tenant is on file it asks for its bill', () => {
        expect(cardVacancy({ ...base, tenancy: none, existing: reading })).toMatchObject({ mode: 'vacant', arrived: false });
        expect(cardVacancy({ ...base, tenancy: tenant, existing: reading })).toMatchObject({ mode: 'vacant', arrived: true });
        expect(cardVacancy({ ...base, tenancy: tenant, existing: reading, answer: 'tenant' })).toMatchObject({ mode: 'tenant', arrived: false });
    });
    it('waits while the records are read, asks when they cannot be', () => {
        expect(cardVacancy({ ...base, status: 'loading' })).toBeNull();
        expect(cardVacancy({ ...base, status: 'loading', existing: bill })).toMatchObject({ mode: 'tenant' });
        expect(cardVacancy({ ...base, status: 'failed' })).toMatchObject({ mode: 'ask', why: 'unchecked' });
    });
    it('markets and hotels are untouched', () => {
        expect(cardVacancy({ ...base, applies: false, status: 'off' })).toEqual({ mode: 'tenant', why: 'tenant', canSwitch: false, billed: false, arrived: false });
    });
});
