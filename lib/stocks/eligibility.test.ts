import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { savingsEligibility, stockEligibility } from './eligibility.ts';

describe('stock eligibility', () => {
    it('allows a Zambian user who is not a US person', () => {
        assert.equal(stockEligibility('ZM', true).allowed, true);
        assert.equal(stockEligibility('Zambia', true).allowed, true);
    });

    it('blocks US persons and Robinhood-restricted places', () => {
        for (const country of ['US', 'United States', 'CA', 'GB', 'UK', 'CH', 'CU', 'BY', 'IR', 'KP', 'RU', 'SY', 'UA', 'SS', 'SD', 'MM', 'VE']) {
            const decision = stockEligibility(country, true);
            assert.equal(decision.allowed, false, country);
        }
        assert.equal(stockEligibility('ZM', false).allowed, false);
    });
});

describe('USDY eligibility', () => {
    it('allows Zambia', () => {
        assert.equal(savingsEligibility('ZM', true).allowed, true);
    });

    it('blocks Ondo prohibited countries and US persons', () => {
        for (const country of ['US', 'AF', 'CA', 'CU', 'KP', 'IR', 'LY', 'MM', 'RU', 'SO', 'SS', 'SD', 'SY', 'VE', 'UA', 'BY']) {
            assert.equal(savingsEligibility(country, true).allowed, false, country);
        }
        assert.equal(savingsEligibility('ZM', false).allowed, false);
    });

    it('blocks qualified-investor countries Stepay cannot verify', () => {
        for (const country of ['BR', 'DE', 'FR', 'GB', 'CH', 'SG', 'HK']) {
            const decision = savingsEligibility(country, true);
            assert.equal(decision.allowed, false, country);
            assert.match(decision.reason ?? '', /qualified|professional|US persons/i);
        }
    });
});
