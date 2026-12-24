// The real scraper, run in a real browser against a small fake PowerSchool.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

// The fake portal is on localhost, which the real URL checks rightly refuse.
vi.mock('@/lib/safeUrl', () => ({ assertPowerSchoolUrl: (url: string) => new URL(url).origin }));
vi.mock('@/lib/publicHost', () => ({ assertPublicHost: async () => {} }));

import { scrapePowerSchool, verifyPowerSchoolLogin } from '@/lib/powerschool';

const page = (body: string) => `<!DOCTYPE html><html><body>${body}</body></html>`;
const login = page(`<form method="post" action="/login">
  <input id="fieldAccount" name="account"><input id="fieldPassword" name="pw" type="password">
  <button id="btn-enter-sign-in" type="submit">Sign In</button></form>`);
const row = (period: string, frn: string, grade: string, name: string, absences = '0', tardies = '0') => `<tr><td>${period}</td>
  <td>-</td><td>A</td><td><a href="scores.html?frn=${frn}&fg=S1">${grade}</a></td>
  <td><b>${name}</b> <a href="mailto:t@example.org">Email Smith, Pat</a> - Rm: 12</td>
  <td><a href="attendancedates.html?frn=${frn}">${absences}</a></td><td>${tardies}</td></tr>`;
const home = page(`<div id="content-main"><table><tr><th rowspan="2">Exp</th><th colspan="2">This Week</th><th rowspan="2">S1</th><th rowspan="2">Course</th>
  <th rowspan="2">Absences</th><th rowspan="2">Tardies</th></tr><tr><th>M</th><th>T</th></tr>
  ${row('1(A)', '001', 'A 95.5', 'Biology', '3', '1')}${row('2(A)', '002', 'B 84', 'World History')}</table></div>`);
// Like the real skins that fill the assignments in with a request after the page
// (here, 350 ms later): the header is on screen before any row is.
const scores = (frn: string) => page(`<table id="scoresTableAssignments">
  <tr><th>Due Date</th><th>Category</th><th>Assignment</th><th>Score</th><th>%</th></tr></table>
  <script>fetch('/rows?frn=${frn}').then(r => r.text()).then(h => document.querySelector('table').insertAdjacentHTML('beforeend', h))</script>`);
const rows = (frn: string) => [1, 2].map((n) => `<tr><td>09/1${n}/2026</td><td>Homework</td><td>Worksheet ${frn}-${n}</td><td>9/10</td><td>90</td></tr>`).join('');

let server: Server;
let url: string;

beforeAll(async () => {
  server = createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url!, 'http://x');
    const signedIn = (req.headers.cookie ?? '').includes('ps=1');
    const send = (body: string) => { res.setHeader('content-type', 'text/html'); res.end(body); };
    if (pathname === '/login') {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        if (new URLSearchParams(body).get('pw') !== 'right') return send(login.replace('<form', '<div class="feedback-alert">Invalid username or password</div><form'));
        res.writeHead(302, { 'set-cookie': 'ps=1; Path=/', location: '/guardian/home.html' }).end();
      });
      return;
    }
    if (!signedIn) return send(login);
    if (pathname === '/guardian/home.html') return send(home);
    if (pathname === '/guardian/scores.html') return send(scores(searchParams.get('frn')!));
    if (pathname === '/rows') return void setTimeout(() => send(rows(searchParams.get('frn')!)), 350);
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => { server.close(); });

describe('PowerSchool scraper', () => {
  it('signs in and reads classes, grades and late-loading assignments', async () => {
    const result = await scrapePowerSchool({ url, username: 'student', password: 'right' });
    expect(result.classes.map((c) => [c.name, c.period, c.grade, c.gradePercent, c.room])).toEqual([
      ['Biology', 1, 'A', 95.5, '12'],
      ['World History', 2, 'B', 84, '12'],
    ]);
    expect(result.classes.map((c) => [c.absences, c.tardies])).toEqual([[3, 1], [0, 0]]);
    expect(result.assignments.map((a) => a.title).sort()).toEqual(['Worksheet 001-1', 'Worksheet 001-2', 'Worksheet 002-1', 'Worksheet 002-2']);
  });

  it('reports a wrong password', async () => {
    const result = await verifyPowerSchoolLogin({ url, username: 'student', password: 'wrong' });
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/login failed/i);
  });
});
