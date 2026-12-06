import { describe, it, expect } from 'vitest';
import { NodeFlag, HEAT_MASK, HEAT_SHIFT } from './types';
describe('flags', () => {
  it('heat bits do not overlap flag bits', () => {
    const all = Object.values(NodeFlag).reduce((a, b) => a | b, 0);
    expect(all & HEAT_MASK).toBe(0);
    expect((0xff << HEAT_SHIFT) >>> 0).toBe(HEAT_MASK >>> 0);
  });
});
