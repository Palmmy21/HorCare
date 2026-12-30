import { afterEach, describe, expect, it, vi } from 'vitest';

// The saved sign-in comes back only after authStateReady resolves, as on a page that was just reloaded.
const fakeAuth = vi.hoisted(() => {
  const a: { currentUser: { getIdToken: () => Promise<string> } | null; authStateReady: () => Promise<void> } = {
    currentUser: null,
    authStateReady: async () => {
      await new Promise(r => setTimeout(r, 5));
      a.currentUser = { getIdToken: async () => 'restored-token' };
    },
  };
  return a;
});
vi.mock('../firebase/config', () => ({ auth: fakeAuth }));

import { apiPost } from './api';

afterEach(() => { vi.unstubAllGlobals(); fakeAuth.currentUser = null; });

describe('apiPost on a page that was just reloaded', () => {
  it('waits for the saved sign-in instead of failing as signed out', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ meter_photo: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const r = await apiPost<{ meter_photo: boolean }>('housekeepers', { action: 'features' });
    expect(r.meter_photo).toBe(true);
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer restored-token');
  });

  it('still answers unauthenticated when nobody is signed in', async () => {
    vi.stubGlobal('fetch', vi.fn());
    fakeAuth.authStateReady = async () => {};
    await expect(apiPost('housekeepers', {})).rejects.toMatchObject({ status: 401, code: 'unauthenticated' });
  });
});
