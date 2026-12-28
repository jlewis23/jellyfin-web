import { describe, expect, it } from 'vitest';

import { hasTitleEnded } from './hasTitleEnded';

describe('hasTitleEnded', () => {
    const second = 10_000_000;

    it('should accept a stop close to the end', () => {
        expect(hasTitleEnded(60 * second, 60 * second)).toBe(true);
        expect(hasTitleEnded(58 * second, 60 * second)).toBe(true);
    });

    it('should not take an early stop for the end', () => {
        expect(hasTitleEnded(30 * second, 60 * second)).toBe(false);
        expect(hasTitleEnded(0, 60 * second)).toBe(false);
    });

    it('should allow less for short titles', () => {
        expect(hasTitleEnded(3 * second, 5 * second)).toBe(false);
    });
});
