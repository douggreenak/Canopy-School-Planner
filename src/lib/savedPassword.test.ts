import { describe, expect, it } from 'vitest';
import { savedPasswordApplies } from './savedPassword';

const saved = { url: 'https://school.example.org/guardian/home.html', username: 's123' };

describe('savedPasswordApplies', () => {
  it('allows the same portal and username', () => {
    expect(savedPasswordApplies(saved, 'https://school.example.org', ' s123 ')).toBe(true);
  });
  it('refuses another site, a lookalike or another username', () => {
    expect(savedPasswordApplies(saved, 'https://evil.example.com', 's123')).toBe(false);
    expect(savedPasswordApplies(saved, 'https://school.example.org.evil.example.com', 's123')).toBe(false);
    expect(savedPasswordApplies(saved, 'https://school.example.org:8443', 's123')).toBe(false);
    expect(savedPasswordApplies(saved, saved.url, 'someone-else')).toBe(false);
  });
});
