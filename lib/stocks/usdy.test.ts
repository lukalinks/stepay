import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { divideHuman, multiplyHuman, subtractHuman } from './decimals.ts';
import { stellarHorizonIsTestnet } from './config.ts';
import { chooseSavingsRoute, parseOndoUsdyApy, quoteFromStrictSend } from './usdy.ts';

describe('USDY', () => {
    it('uses the Stellar DEX when SODAX has USDY only on Sui', () => {
        const choice = chooseSavingsRoute([
            { chain: 'sui', symbol: 'USDY' },
            { chain: 'stellar', symbol: 'USDC' },
        ]);
        assert.equal(choice.route, 'stellar_dex');
        assert.match(choice.reason, /not on Stellar/);
    });

    it('uses SODAX when a Stellar USDY token is listed', () => {
        const choice = chooseSavingsRoute([{ chain: 'stellar', symbol: 'USDY' }]);
        assert.equal(choice.route, 'sodax');
    });

    it('reads the APY printed under the official page label', () => {
        const html = '<p class="css-fgsbyx">APY</p><p class="MuiTypography-root MuiTypography-h5-gx">3.75%</p>';
        assert.equal(parseOndoUsdyApy(html), 3.75);
        assert.equal(parseOndoUsdyApy('<html>no yield here</html>'), null);
    });

    it('reads a direct Horizon strict-send path', () => {
        const quote = quoteFromStrictSend({
            source_amount: '10.0000000',
            destination_amount: '8.6714712',
            path: [],
        });
        assert.equal(quote.direct, true);
        assert.equal(quote.destinationAmount, '8.6714712');
        assert.throws(() => quoteFromStrictSend({ source_amount: '1', destination_amount: '0' }));
    });

    it('values a USDY balance and accrued gain in USDC', () => {
        const balance = '80';
        const price = '1.1532';
        const cost = '91.2';
        const value = multiplyHuman(balance, price);
        assert.equal(value, '92.256');
        assert.equal(subtractHuman(value, cost), '1.056');
        assert.equal(divideHuman('250', '25'), '10');
    });
});

describe('testnet guard', () => {
    it('refuses live mode when Horizon or the passphrase is testnet', () => {
        assert.equal(stellarHorizonIsTestnet({ STELLAR_TESTNET: 'true' }), true);
        assert.equal(stellarHorizonIsTestnet({ HORIZON_URL: 'https://horizon-testnet.stellar.org' }), true);
        assert.equal(stellarHorizonIsTestnet({ STELLAR_NETWORK_PASSPHRASE: 'Test SDF Network ; September 2015' }), true);
        assert.equal(stellarHorizonIsTestnet({}), false);
    });
});
