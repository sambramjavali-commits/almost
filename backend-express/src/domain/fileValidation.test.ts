import { describe, expect, it } from 'vitest';
import { matchesMime } from './fileValidation.js';

describe('evidence MIME signature validation', () => {
  it('accepts supported content signatures', () => {
    expect(matchesMime(Buffer.from([0xff, 0xd8, 0xff, 0x00]), 'image/jpeg')).toBe(true);
    expect(matchesMime(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), 'image/png')).toBe(true);
    expect(matchesMime(Buffer.from('%PDF-1.7'), 'application/pdf')).toBe(true);
    expect(matchesMime(Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), 'video/webm')).toBe(true);
  });

  it('rejects mismatched and unsupported file types', () => {
    expect(matchesMime(Buffer.from('%PDF-1.7'), 'image/png')).toBe(false);
    expect(matchesMime(Buffer.from('anything'), 'text/plain')).toBe(false);
  });
});
