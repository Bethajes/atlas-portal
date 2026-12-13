import { describe, expect, it } from 'vitest';
import { statusLabel } from './RequestStatusBadge.jsx';

describe('RequestStatusBadge helpers', () => {
  it('formats workflow statuses for display', () => {
    expect(statusLabel('UNDER_REVIEW')).toBe('UNDER REVIEW');
    expect(statusLabel('CLEARANCE_PENDING')).toBe('CLEARANCE PENDING');
    expect(statusLabel('COMPLETED')).toBe('COMPLETED');
  });

  it('falls back to PENDING for missing values', () => {
    expect(statusLabel(undefined)).toBe('PENDING');
    expect(statusLabel(null)).toBe('PENDING');
  });
});
