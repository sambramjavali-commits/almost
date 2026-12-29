import { describe, expect, it } from 'vitest';
import { canTransitionIncident } from './incident.js';

describe('incident transitions', () => {
  it('allows only the forward review steps before closure', () => {
    expect(canTransitionIncident('reported', 'acknowledged')).toBe(true);
    expect(canTransitionIncident('acknowledged', 'investigating')).toBe(true);
  });

  it('rejects skipping, reopening, and self transitions', () => {
    expect(canTransitionIncident('reported', 'investigating')).toBe(false);
    expect(canTransitionIncident('investigating', 'acknowledged')).toBe(false);
    expect(canTransitionIncident('closed', 'reported')).toBe(false);
    expect(canTransitionIncident('reported', 'reported')).toBe(false);
  });
});
