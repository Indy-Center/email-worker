// Smoke test that the emitted dist surface is what we expect. Imports from `../dist` (built by
// `npm run build:lib`, which runs before `npm test`) so it exercises what consumers receive.
//
// If this file fails to compile, the package contract is broken.

import { describe, expect, it } from 'vitest';
import type {
	Audience,
	BroadcastRequest,
	BroadcastResult,
	BroadcastStatus,
	EmailBinding,
	EmailRpc
} from '../dist';

describe('published surface', () => {
	it('exposes the expected types', () => {
		const audience: Audience = { ratings: ['S1'] };
		const request: BroadcastRequest = { subject: 's', html: 'h', audience, requestedBy: '1' };
		const result: BroadcastResult = { broadcastId: 'b', recipientCount: 1, withoutEmail: 0 };
		const status: BroadcastStatus = {
			broadcastId: 'b',
			subject: 's',
			recipientCount: 1,
			sent: 1,
			failed: 0,
			pending: 0,
			createdAt: new Date()
		};
		const rpc = {} as unknown as EmailRpc;
		// EmailBinding can't be constructed but should be assignable from any Service<EmailRpc>.
		type _b = EmailBinding;
		expect([request, result, status, rpc]).toHaveLength(4);
	});
});
