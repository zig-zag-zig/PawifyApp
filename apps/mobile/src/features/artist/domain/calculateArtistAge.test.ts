import { describe, expect, it } from 'vitest';
import { calculateArtistAge } from './calculateArtistAge';

describe('calculateArtistAge', () => {
    it('calculates age with full dates', () => {
        // Artist formed on 2000-06-15, today is effectively "now" in the test
        const age = calculateArtistAge('2000-01-01');
        // Should be at least 25 (2025-2000)
        expect(age).toBeGreaterThanOrEqual(25);
    });

    it('computes a living artist age from any date in the year', () => {
        // Regression: this derived a "future" month from the wall clock as
        // `getMonth() + 2`, which is 13 in December. That parsed as an invalid
        // date and returned NaN, so the suite failed every December. A fixed
        // birthday with the real clock keeps the no-end-date path covered.
        const now = new Date();
        const age = calculateArtistAge('2000-12-15');
        const yearDiff = now.getFullYear() - 2000;
        const birthdayPassed = now.getMonth() > 11 || (now.getMonth() === 11 && now.getDate() >= 15);

        expect(age).toBe(yearDiff - (birthdayPassed ? 0 : 1));
    });

    it('calculates age with end date (historical artist)', () => {
        const age = calculateArtistAge('1970-01-01', '2020-01-01');
        expect(age).toBe(50);
    });

    it('returns correct age when end date is before birthday in that year', () => {
        // Born June 15 1970, ended March 1 2020 -> should be 49 not 50
        const age = calculateArtistAge('1970-06-15', '2020-03-01');
        expect(age).toBe(49);
    });

    it('returns correct age when end date is after birthday in that year', () => {
        // Born June 15 1970, ended Aug 1 2020 -> should be 50
        const age = calculateArtistAge('1970-06-15', '2020-08-01');
        expect(age).toBe(50);
    });
});
