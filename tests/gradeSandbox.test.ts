// The Grade Sandbox and the grade-outlook chart, driven through a real browser.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import type { Browser, Page } from 'puppeteer-core';
import { register, client, makeClass } from './helpers/api';
import { launch, signedInPage, clickButton, waitForText as rawWaitForText, sleep } from './helpers/browser';
import type { Homework } from '@/types';

let browser: Browser;
beforeAll(async () => { browser = await launch(); });
afterAll(async () => { await browser?.close(); });

const SHOTS = process.env.E2E_SHOTS_DIR;
async function shot(page: Page, name: string) { if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true }); }

let n = 0;
const hw = (classId: string, title: string, category: string, earned: number, possible: number, extra: Partial<Homework> = {}): Homework => ({
  id: `hw-ui-${Date.now().toString(36)}-${n++}`, classId, title, description: '', dueDate: '2026-11-20', completed: true,
  priority: 'medium', source: 'powerschool', category, score: `${earned}/${possible}`, scorePercent: (earned / possible) * 100, ...extra,
});

async function seed(testCount: number) {
  const session = await register();
  const api = client(session);
  const cls = makeClass(1, 'AP Chemistry', [1, 3], '08:00', '09:00', { source: 'powerschool', sourceId: 'ps-ui', categoryWeights: { Tests: 70, Homework: 30 }, grade: 'B', gradePercent: 84 });
  await api.post('/api/classes', cls);
  const scores = [80, 85, 90, 70, 95].slice(0, testCount);
  for (const [i, s] of scores.entries()) await api.post('/api/homework', hw(cls.id, `Unit Test ${i + 1}`, 'Tests', s, 100, { sourceId: `t${i}` }));
  await api.post('/api/homework', hw(cls.id, 'Worksheet', 'Homework', 9, 10, { sourceId: 'h1' }));
  return { session, api, cls };
}

// Like waitForText, but on a timeout saves a screenshot and says which text never showed up.
async function waitForText(page: Page, text: string) {
  try { await rawWaitForText(page, text); } catch (e) {
    await shot(page, `timeout-${text.replace(/\W+/g, '-').slice(0, 30)}`);
    throw new Error(`Timed out waiting for "${text}": ${(e as Error).message}`);
  }
}

const bodyText = (page: Page) => page.evaluate(() => document.body.innerText);
// The sandbox banner shows "Saving…" then "Saved" (the sidebar has its own "Saved", so look only inside the banner).
const waitBannerSaved = (page: Page) =>
  page.waitForFunction(() => document.querySelector('.MuiAlert-action')?.textContent?.includes('Saved') ?? false, { timeout: 15000 });

describe('Grade Sandbox', () => {
  it('is off by default, saves pretend grades, asks before loading them again, and resets', async () => {
    const { session, api, cls } = await seed(5);
    const page = await signedInPage(browser, session, `/grades/${cls.id}`);
    await waitForText(page, 'Grade Sandbox');
    expect(await bodyText(page)).not.toContain('Grade Sandbox is on');
    expect(await bodyText(page)).toContain('84.0%'); // the real PowerSchool grade
    await shot(page, '1-real');

    await clickButton(page, 'Grade Sandbox');
    await waitForText(page, 'Grade Sandbox is on');
    expect(await bodyText(page)).toContain('real grade 84.0%');

    // Pretend a perfect score on the first test (an 80/100 in real life).
    const field = await page.waitForSelector('input[aria-label="Pretend score percent for Unit Test 1"]');
    await field!.click();
    await page.keyboard.type('100');
    await waitBannerSaved(page);
    const after = await bodyText(page);
    expect(after).toMatch(/Pretend grade · real grade 84\.0% \(\+/); // grade went up
    expect(after).toContain('real: 80/100');
    await shot(page, '2-sandbox-on');
    // Real data and the real grade are untouched.
    expect((await api.get<Homework[]>('/api/homework')).find((h) => h.title === 'Unit Test 1')?.scorePercent).toBe(80);
    expect(Object.values(await api.get<Record<string, Record<string, number>>>('/api/grade-sandbox'))[0]).toEqual({ t0: 100 });

    // Turning it off puts everything back.
    await clickButton(page, 'Grade Sandbox: On');
    await sleep(500);
    expect(await bodyText(page)).not.toContain('Grade Sandbox is on');
    expect(await bodyText(page)).not.toContain('Pretend grade');

    // Come back later (reload): still off, and turning it on asks about the saved pretend grades.
    await page.reload({ waitUntil: 'networkidle2' });
    await waitForText(page, 'Grade Sandbox');
    expect(await bodyText(page)).not.toContain('Grade Sandbox is on');
    await clickButton(page, 'Grade Sandbox');
    await waitForText(page, 'Load your previous pretend grades?');
    await shot(page, '3-load-previous');
    await clickButton(page, 'Load previous');
    await waitForText(page, 'Grade Sandbox is on');
    const loaded = await page.$eval('input[aria-label="Pretend score percent for Unit Test 1"]', (el) => (el as HTMLInputElement).value);
    expect(loaded).toBe('100');

    // Reset changes (let the previous dialog finish fading out first)
    await sleep(600);
    await clickButton(page, 'Reset changes');
    await waitForText(page, 'Reset all pretend grades?');
    await sleep(300);
    await clickButton(page, 'Reset');
    await waitForText(page, 'reset to your real grades');
    const cleared = await page.$eval('input[aria-label="Pretend score percent for Unit Test 1"]', (el) => (el as HTMLInputElement).value);
    expect(cleared).toBe('');
    expect(await api.get('/api/grade-sandbox')).toEqual({});

    // "Use real grades" is the default answer when saved ones exist: it starts clean.
    await page.type('input[aria-label="Pretend score percent for Unit Test 2"]', '60');
    await waitBannerSaved(page);
    await clickButton(page, 'Grade Sandbox: On');
    await sleep(300);
    await clickButton(page, 'Grade Sandbox');
    await waitForText(page, 'Load your previous pretend grades?');
    await sleep(300);
    await page.keyboard.press('Enter'); // the focused default button
    await waitForText(page, 'Grade Sandbox is on');
    expect(await page.$eval('input[aria-label="Pretend score percent for Unit Test 2"]', (el) => (el as HTMLInputElement).value)).toBe('');
    await page.close();
  });
});

describe('Grade outlook chart', () => {
  it('Final Calc: whole letters only, probability explained from quizzes and tests', async () => {
    const { session, cls } = await seed(5);
    const page = await signedInPage(browser, session, `/grades/${cls.id}`);
    await waitForText(page, 'Final Calc');
    await clickButton(page, 'Final Calc');
    await waitForText(page, 'FINAL GRADE OUTLOOK');
    const text = await bodyText(page);
    expect(text).toContain('Probability is calculated from the data of your 5 graded quizzes and tests');
    for (const bad of ['A-', 'B+', 'B-', 'C+', 'C-', 'D+']) expect(text).not.toContain(bad);
    expect(await page.$('svg[role="img"]')).toBeTruthy();
    await shot(page, '4-final-calc');
    await page.close();
  });

  it('Final Calc: no probability (just the bar) when there are too few quizzes/tests', async () => {
    const { session, cls } = await seed(2);
    const page = await signedInPage(browser, session, `/grades/${cls.id}`);
    await waitForText(page, 'Final Calc');
    await clickButton(page, 'Final Calc');
    await waitForText(page, 'FINAL GRADE OUTLOOK');
    const text = await bodyText(page);
    expect(text).toContain('No probability shown');
    expect(text).not.toContain('Probability is calculated from the data');
    await shot(page, '5-final-calc-no-probability');
    await page.close();
  });

  it('assignment simulator: dragging changes the predicted grade; whole letters; probability only for a test', async () => {
    const { session, cls } = await seed(5);
    const page = await signedInPage(browser, session, `/grades/${cls.id}`);
    await waitForText(page, 'Unit Test 1');
    await page.evaluate(() => { [...document.querySelectorAll('[role="button"]')].find((e) => e.textContent?.includes('Unit Test 1'))?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await waitForText(page, 'What if I score');
    const read = () => page.evaluate(() => {
      const boxes = [...document.querySelectorAll('[role="dialog"] p')].map((p) => p.textContent ?? '');
      return boxes.join('|');
    });
    const slider = await page.waitForSelector('[role="dialog"] input[type="range"]');
    await slider!.focus();
    await page.keyboard.press('End'); // 100
    await sleep(300);
    const high = await bodyText(page);
    await page.keyboard.press('Home'); // 0
    await sleep(300);
    const low = await bodyText(page);
    expect(high).not.toEqual(low);
    expect(high).toMatch(/\+[\d.]+ points higher/);
    expect(low).toMatch(/[\d.]+ points lower/);
    for (const bad of ['A-', 'B+', 'B-', 'C+', 'C-']) expect(high + low).not.toContain(bad);
    expect(high).toContain('Probability is calculated from the data');
    await shot(page, '6-simulator-test');
    void read;
    await page.keyboard.press('Escape');
    await sleep(400);

    // A homework item is not a quiz/test: no probability, bar only.
    await page.evaluate(() => { [...document.querySelectorAll('[role="button"]')].find((e) => e.textContent?.includes('Worksheet'))?.dispatchEvent(new MouseEvent('click', { bubbles: true })); });
    await waitForText(page, 'not a quiz or test');
    await shot(page, '7-simulator-homework');
    await page.close();
  });
});
