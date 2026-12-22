import { describe, expect, it, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { resetRateLimits } from '@/lib/rateLimit';

const mocks = vi.hoisted(() => ({
  verify: vi.fn(),
  start: vi.fn(),
}));

vi.mock('@/lib/auth', () => ({ getSessionUserId: vi.fn(async () => 'student-a') }));
vi.mock('@/lib/db', () => ({
  getPowerSchoolCredentials: vi.fn(async () => ({ url: 'https://school.example.org', username: 's1', password: 'saved' })),
  getSyncStatus: vi.fn(),
}));
vi.mock('@/lib/powerschool', () => ({ verifyPowerSchoolLogin: mocks.verify }));
vi.mock('@/lib/powerschoolSync', () => ({ startPowerSchoolSync: mocks.start, runPowerSchoolSync: vi.fn() }));

const sync = (await import('./route')).POST;
const verify = (await import('./verify/route')).POST;
const request = (body: object) => new NextRequest('https://app.example/api/powerschool', { method: 'POST', body: JSON.stringify(body) });

beforeEach(() => {
  vi.clearAllMocks();
  resetRateLimits();
  mocks.verify.mockResolvedValue({ ok: true, log: [] });
});

describe('saved PowerSchool password', () => {
  it('is never sent to a different site', async () => {
    for (const post of [sync, verify]) {
      const response = await post(request({ url: 'https://evil.example.com' }));
      expect(response.status).toBe(400);
    }
    expect(mocks.verify).not.toHaveBeenCalled();
    expect(mocks.start).not.toHaveBeenCalled();
  });

  it('is still used for the portal it was saved with', async () => {
    expect((await verify(request({}))).status).toBe(200);
    expect(mocks.verify).toHaveBeenCalledWith({ url: 'https://school.example.org', username: 's1', password: 'saved' });
  });

  it('limits how often a user can start a browser', async () => {
    for (let i = 0; i < 10; i++) expect((await verify(request({}))).status).toBe(200);
    expect((await verify(request({}))).status).toBe(429);
  });
});
