// Exercises the Email entrypoint over a real service binding, as a consumer would call it. The
// recipients come from the fake community-website Worker in vitest.config.ts.
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

describe('rpc', () => {
	it('broadcast queues and getBroadcast reports it', async () => {
		const { broadcastId, recipientCount, withoutEmail } = await env.EMAIL.broadcast({
			subject: 'FNO Friday',
			html: '<p>Hi {{firstName}}</p>',
			requestedBy: '1'
		});
		expect(recipientCount).toBe(2);
		expect(withoutEmail).toBe(1);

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
});
