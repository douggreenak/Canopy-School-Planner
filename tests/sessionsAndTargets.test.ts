import { describe, it, expect } from 'vitest';
import { createHash } from 'crypto';
import { BASE } from './helpers/env';
import { register, client, demoClasses, fakeIp, type Session } from './helpers/api';
import { testDb } from './helpers/db';
import type { SchoolClass } from '@/types';
import type { SessionInfo } from '@/lib/db';

async function login(s: Session, userAgent: string): Promise<Session> {
  const res = await fetch(`${BASE}/api/auth`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': fakeIp(), 'user-agent': userAgent },
    body: JSON.stringify({ action: 'login', username: s.username, password: s.password }),
  });
  return { ...s, token: /sp-session=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')![1] };
}
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Safari/604.1';
const status = async (token: string) => (await fetch(`${BASE}/api/classes`, { headers: { authorization: `Bearer ${token}` } })).status;

describe('signed-in devices', () => {
  it('lists sessions, signs one out, then all others', async () => {
    const first = await register();
    const phone = await login(first, IPHONE);
    const third = await login(first, IPHONE);
    const me = client(first);
    const list = await me.get<SessionInfo[]>('/api/sessions');
    expect(list).toHaveLength(3);
    expect(list[0].current).toBe(true);
    expect(list.filter((s) => s.device === 'Safari on iPhone')).toHaveLength(2);

    // Another account can't sign this one's devices out.
    const stranger = client(await register());
    expect((await stranger.del(`/api/sessions?id=${list[1].id}`)).status).toBe(404);

    expect((await me.del(`/api/sessions?id=${list[1].id}`)).status).toBe(200);
    expect([await status(phone.token), await status(third.token)].sort()).toEqual([200, 401]);
    expect((await me.del('/api/sessions?others=1')).status).toBe(200);
    expect([await status(phone.token), await status(third.token), await status(first.token)]).toEqual([401, 401, 200]);
  });

  it('does not accept a stored session hash as a login', async () => {
    const s = await register();
    const hash = createHash('sha256').update(s.token).digest('hex');
    const conn = await testDb();
    try {
      const [rows] = await conn.query('SELECT id FROM sessions WHERE id = ?', [hash]);
      expect(rows).toHaveLength(1);
    } finally {
      await conn.end();
    }
    expect(await status(hash)).toBe(401);
    expect(await status(s.token)).toBe(200);
  });
});

describe('target grades', () => {
  it('sets, keeps through a class edit, and clears a target', async () => {
    const api = client(await register());
    const [cls] = demoClasses();
    await api.post('/api/classes', cls);
    const patch = (targetPercent: unknown) => api.raw('/api/classes', { method: 'PATCH', body: JSON.stringify({ id: cls.id, targetPercent }) });
    const target = async () => (await api.get<SchoolClass[]>('/api/classes'))[0].targetPercent;

    expect((await patch(101)).status).toBe(400);
    expect((await patch('90')).status).toBe(400);
    expect((await patch(92.5)).status).toBe(200);
    expect(await target()).toBe(92.5);
    await api.put('/api/classes', { ...cls, name: 'Renamed' });
    expect(await target()).toBe(92.5);
    expect((await patch(null)).status).toBe(200);
    expect(await target()).toBeUndefined();
  });
});

describe('staying signed in', () => {
  const YEAR = 365 * 24 * 60 * 60 * 1000;

  it('restarts the year each time a session is used, and renews the cookie', async () => {
    const s = await register();
    const hash = createHash('sha256').update(s.token).digest('hex');
    const conn = await testDb();
    const expiry = async () => {
      const [rows] = await conn.query('SELECT expires_at FROM sessions WHERE id = ?', [hash]);
      return new Date((rows as { expires_at: string }[])[0].expires_at).getTime();
    };
    try {
      // An older, shorter session that was last used a while ago.
      await conn.query('UPDATE sessions SET expires_at = DATE_ADD(NOW(), INTERVAL 2 DAY), last_seen_ms = 0 WHERE id = ?', [hash]);
      const res = await fetch(`${BASE}/api/auth`, { headers: { cookie: `sp-session=${s.token}` } });
      expect(res.headers.get('set-cookie')).toContain(`Max-Age=${YEAR / 1000}`);
      expect(await expiry()).toBeGreaterThan(Date.now() + YEAR - 2 * 24 * 60 * 60 * 1000);

      // One that has already ended stays ended.
      await conn.query('UPDATE sessions SET expires_at = DATE_SUB(NOW(), INTERVAL 3 DAY), last_seen_ms = 0 WHERE id = ?', [hash]);
      expect(await status(s.token)).toBe(401);
    } finally {
      await conn.end();
    }
  });
});
