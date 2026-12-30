// linePush with a retry key: LINE answers 409 when it already took that very message.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { linePush } from './_line.js';

afterEach(() => vi.unstubAllGlobals());
const answer = (status: number) => {
    const f = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(async () => new Response('{}', { status }));
    vi.stubGlobal('fetch', f);
    return f;
};
const KEY = '11111111-2222-4333-a444-555555555555';

describe('linePush', () => {
    it('sends the key, and takes "already accepted" as delivered', async () => {
        const f = answer(409);
        await expect(linePush('U1', [{}], 'tok', { retryKey: KEY })).resolves.toBeUndefined();
        expect(f).toHaveBeenCalledTimes(1);
        expect((f.mock.calls[0][1].headers as Record<string, string>)['X-Line-Retry-Key']).toBe(KEY);
    });
    it('without a key nothing changes: no header, and 409 is an error', async () => {
        const f = answer(409);
        await expect(linePush('U1', [{}], 'tok')).rejects.toThrow('409');
        expect(f.mock.calls[0][1].headers).not.toHaveProperty('X-Line-Retry-Key');
        expect(f.mock.calls[0][1].signal).toBeUndefined();
    });
});
