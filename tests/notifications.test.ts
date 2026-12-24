import { describe, it, expect } from 'vitest';
import { BASE } from './helpers/env';
import { register, client, type Session } from './helpers/api';
import { testDb } from './helpers/db';

const subscription = (id: string) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, keys: { p256dh: 'BPublicKey', auth: 'authSecret' } });

async function rows(id: string) {
  const conn = await testDb();
  try {
    const [found] = await conn.query(
      `SELECT p.user_id FROM push_subscriptions p JOIN sessions s ON s.id = p.session_id WHERE p.id = SHA2(?, 256)`,
      [subscription(id).endpoint],
    );
    return (found as unknown[]).length;
  } finally {
    await conn.end();
  }
}

describe('push notifications', () => {
  it('hands out one public key and only takes real push services', async () => {
    const api = client(await register());
    const first = await api.get<{ publicKey: string }>('/api/notifications');
    expect(first.publicKey.length).toBeGreaterThan(40);
    expect(await api.get('/api/notifications')).toEqual(first);
    expect((await api.post('/api/notifications', { subscription: { ...subscription('x'), endpoint: 'https://localhost/steal' } })).status).toBe(400);
    expect((await fetch(`${BASE}/api/notifications`)).status).toBe(401);
    expect((await fetch(`${BASE}/api/notifications/cron`)).status).toBe(401);
  });

  it('ties a device to its sign-in, and only its owner can remove it', async () => {
    const owner: Session = await register();
    const api = client(owner);
    const id = `dev-${Date.now()}`;
    expect((await api.post('/api/notifications', { subscription: subscription(id) })).status).toBe(200);
    expect(await rows(id)).toBe(1);

    const stranger = client(await register());
    await stranger.raw('/api/notifications', { method: 'DELETE', body: JSON.stringify({ endpoint: subscription(id).endpoint }) });
    expect(await rows(id)).toBe(1);

    // Signing out ends the session the subscription hangs from, so nothing more is sent to it.
    await api.post('/api/auth', { action: 'logout' });
    expect(await rows(id)).toBe(0);
  });

  it('saves the notification switches', async () => {
    const api = client(await register());
    expect((await api.post('/api/settings', { key: 'notifyDue', value: 'false' })).status).toBe(200);
    expect((await api.post('/api/settings', { key: 'notifyDue', value: 'maybe' })).status).toBe(400);
    expect((await api.post('/api/settings', { key: 'notifyDueHour', value: '18' })).status).toBe(200);
    expect((await api.post('/api/settings', { key: 'notifyDueHour', value: '24' })).status).toBe(400);
    expect((await api.post('/api/settings', { key: 'notifyGradesAfter', value: 'any' })).status).toBe(200);
    expect(await api.get('/api/settings')).toMatchObject({ notifyDue: 'false' });
  });
});
