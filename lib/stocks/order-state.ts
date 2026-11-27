export const ORDER_STATUSES = [
    'quoted',
    'pending_confirm',
    'trustline_required',
    'pending_signature',
    'submitted',
    'pending',
    'relaying',
    'relayed',
    'posting_execution',
    'posted_execution',
    'solved',
    'failed',
    'cancelled',
    'expired',
] as const;

export type OrderStatus = (typeof ORDER_STATUSES)[number];

export type OrderEvent =
    | { type: 'send_code' }
    | { type: 'code_verified'; needsTrustline: boolean }
    | { type: 'trustline_signed' }
    | { type: 'intent_signed' }
    | { type: 'dex_filled' }
    | { type: 'pipeline'; status: string }
    | { type: 'fail' }
    | { type: 'cancel' }
    | { type: 'expire' };

const TERMINAL = new Set<OrderStatus>(['solved', 'failed', 'cancelled', 'expired']);

const PIPELINE: OrderStatus[] = [
    'pending',
    'relaying',
    'relayed',
    'posting_execution',
    'posted_execution',
    'solved',
    'failed',
];

export class OrderTransitionError extends Error {
    constructor(from: OrderStatus, event: string) {
        super(`Cannot apply ${event} from ${from}`);
        this.name = 'OrderTransitionError';
    }
}

export function isTerminal(status: OrderStatus): boolean {
    return TERMINAL.has(status);
}

/** Map a SODAX submit-tx pipeline string onto our order status. */
export function mapSodaxPipelineStatus(status: string): OrderStatus | null {
    if (status === 'inserted' || status === 'duplicate') return 'submitted';
    if ((PIPELINE as string[]).includes(status)) return status as OrderStatus;
    return null;
}

const MOCK_STEPS: OrderStatus[] = ['submitted', 'pending', 'relaying', 'relayed', 'solved'];

/** One step forward in mock mode. Terminal and unknown statuses stay put. */
export function advanceMockPipeline(status: OrderStatus): OrderStatus {
    const index = MOCK_STEPS.indexOf(status);
    if (index < 0 || index === MOCK_STEPS.length - 1) return status;
    return MOCK_STEPS[index + 1];
}

export function transition(from: OrderStatus, event: OrderEvent): OrderStatus {
    if (isTerminal(from) && event.type !== 'pipeline') {
        throw new OrderTransitionError(from, event.type);
    }

    switch (event.type) {
        case 'send_code':
            if (from === 'quoted') return 'pending_confirm';
            break;
        case 'code_verified':
            if (from === 'pending_confirm') {
                return event.needsTrustline ? 'trustline_required' : 'pending_signature';
            }
            break;
        case 'trustline_signed':
            if (from === 'trustline_required') return 'pending_signature';
            break;
        case 'intent_signed':
            if (from === 'pending_signature') return 'submitted';
            break;
        case 'dex_filled':
            if (from === 'submitted' || from === 'pending_signature') return 'solved';
            break;
        case 'pipeline': {
            const next = mapSodaxPipelineStatus(event.status);
            if (!next) throw new OrderTransitionError(from, `pipeline:${event.status}`);
            if (next === 'failed') {
                if (from === 'solved') throw new OrderTransitionError(from, 'pipeline:failed');
                return 'failed';
            }
            if (from === 'submitted' || from === 'pending_signature' || PIPELINE.includes(from) || from === next) {
                return next;
            }
            break;
        }
        case 'fail':
            if (!isTerminal(from)) return 'failed';
            break;
        case 'cancel':
            if (from === 'quoted' || from === 'pending_confirm' || from === 'trustline_required' || from === 'pending_signature') {
                return 'cancelled';
            }
            break;
        case 'expire':
            if (from === 'pending_confirm' || from === 'quoted') return 'expired';
            break;
        default:
            break;
    }
    throw new OrderTransitionError(from, event.type);
}
