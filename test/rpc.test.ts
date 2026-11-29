// Exercises the Email entrypoint over a real service binding, as a consumer would call it.
import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { makeMember, mockUpstreams } from './helpers/fixtures';

afterEach(() => {
	vi.restoreAllMocks();
});

describe('rpc', () => {
	it('broadcast queues and getBroadcast reports it', async () => {
		mockUpstreams({ members: [makeMember({ cid: 1 }), makeMember({ cid: 2 })] });

		const { broadcastId, recipientCount } = await env.EMAIL.broadcast({
			subject: 'FNO Friday',
			html: '<p>Hi {{firstName}}</p>',
			requestedBy: '1'
		});
		expect(recipientCount).toBe(2);

		const status = await env.EMAIL.getBroadcast(broadcastId);
		expect(status).toMatchObject({
			broadcastId,
			subject: 'FNO Friday',
			recipientCount: 2,
			sent: 0,
			pending: 2
		});
		expect(status?.createdAt).toBeInstanceOf(Date);
	});

	// Error paths are covered in broadcasts.test.ts: an RPC method that throws through the
	// kCurrentWorker binding is also reported as an unhandled rejection by the test pool.

	it('syncRoster refreshes on demand', async () => {
		mockUpstreams({ members: [makeMember({ cid: 1 }), makeMember({ cid: 2, email: null })] });
		expect(await env.EMAIL.syncRoster()).toEqual({ members: 2, withEmail: 1, deactivated: 0 });
	});
});
