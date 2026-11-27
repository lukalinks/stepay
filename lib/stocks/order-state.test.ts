import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { advanceMockPipeline, mapSodaxPipelineStatus, transition } from './order-state.ts';

describe('order state machine', () => {
    it('walks a buy from quote to solved', () => {
        let status = transition('quoted', { type: 'send_code' });
        assert.equal(status, 'pending_confirm');
        status = transition(status, { type: 'code_verified', needsTrustline: true });
        assert.equal(status, 'trustline_required');
        status = transition(status, { type: 'trustline_signed' });
        assert.equal(status, 'pending_signature');
        status = transition(status, { type: 'intent_signed' });
        assert.equal(status, 'submitted');
        status = transition(status, { type: 'pipeline', status: 'pending' });
        status = transition(status, { type: 'pipeline', status: 'solved' });
        assert.equal(status, 'solved');
    });

    it('rejects skips and moves on a finished order', () => {
        assert.throws(() => transition('quoted', { type: 'intent_signed' }));
        assert.throws(() => transition('solved', { type: 'cancel' }));
        assert.throws(() => transition('failed', { type: 'fail' }));
    });

    it('maps SODAX pipeline strings and advances mock fills', () => {
        assert.equal(mapSodaxPipelineStatus('duplicate'), 'submitted');
        assert.equal(mapSodaxPipelineStatus('relaying'), 'relaying');
        assert.equal(mapSodaxPipelineStatus('nope'), null);
        assert.equal(advanceMockPipeline('submitted'), 'pending');
        assert.equal(advanceMockPipeline('relayed'), 'solved');
        assert.equal(advanceMockPipeline('solved'), 'solved');
    });

    it('expires and cancels only while the user has not signed', () => {
        assert.equal(transition('pending_confirm', { type: 'expire' }), 'expired');
        assert.equal(transition('pending_signature', { type: 'cancel' }), 'cancelled');
        assert.throws(() => transition('submitted', { type: 'cancel' }));
    });

    it('marks a Stellar DEX fill as solved', () => {
        assert.equal(transition('submitted', { type: 'dex_filled' }), 'solved');
    });
});
