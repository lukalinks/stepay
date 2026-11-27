import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
    applySlippageBps,
    divideHuman,
    feeFromBps,
    fromSmallestUnit,
    multiplyHuman,
    subtractHuman,
    toSmallestUnit,
} from './decimals.ts';

describe('stellar decimals', () => {
    it('converts 1 USDC to 7-decimal stroops', () => {
        assert.equal(toSmallestUnit('1'), '10000000');
        assert.equal(toSmallestUnit('1.0000001'), '10000001');
        assert.equal(fromSmallestUnit('10000000'), '1');
        assert.equal(fromSmallestUnit('1'), '0.0000001');
    });

    it('floors extra precision instead of rounding up', () => {
        assert.equal(toSmallestUnit('1.00000019'), '10000001');
    });

    it('applies slippage and partner fee with integer math', () => {
        assert.equal(applySlippageBps('10000000', 100), '9900000');
        assert.equal(feeFromBps('10000000', 50), '50000');
        assert.equal(applySlippageBps('644768', 100), '638320');
    });

    it('converts ZMW to USDC at a 25 ZMW rate', () => {
        assert.equal(divideHuman('250', '25'), '10');
        assert.equal(multiplyHuman('2', '3.5'), '7');
    });

    it('rejects junk and never goes negative on subtract', () => {
        assert.throws(() => toSmallestUnit('-1'));
        assert.throws(() => toSmallestUnit('1e7'));
        assert.equal(subtractHuman('1', '2'), '0');
    });
});
