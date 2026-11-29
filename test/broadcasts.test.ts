import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { consumeEmailJobs, createBroadcast, getBroadcastStatus } from '../src/broadcasts';
import {
	envWithCapturedQueue,
	envWithLarry,
	makeBatch,
	makeMember,
	mockUpstreams
} from './helpers/fixtures';

afterEach(() => {
	vi.restoreAllMocks();
});

const roster = () => [
	makeMember({ cid: 1, fname: 'Ada', email: 'ada@example.com', rating_short: 'S2' }),
	makeMember({ cid: 2, fname: 'Bob', rating_short: 'C1', flag_broadcastOptedIn: null }),
	makeMember({
		cid: 3,
		fname: 'Cy',
		rating_short: 'S3',
		membership: 'visit',
		flag_homecontroller: false
	}),
	makeMember({ cid: 4, email: null })
];

function recipientCids(jobs: { recipients: { cid: string }[] }[]) {
	return jobs.flatMap((job) => job.recipients.map((r) => r.cid)).sort();
}

describe('createBroadcast', () => {
	it('defaults to opted-in members with an email, home and visiting', async () => {
		mockUpstreams({ members: roster() });
		const { env: e, jobs } = envWithCapturedQueue(env);

		const result = await createBroadcast(e, { subject: 'Hello', html: '<p>Hi</p>' });
		expect(result.recipientCount).toBe(2);
		expect(recipientCids(jobs)).toEqual(['1', '3']);
	});

	it('includes members who have not opted in when asked', async () => {
		mockUpstreams({ members: roster() });
		const { env: e, jobs } = envWithCapturedQueue(env);

		await createBroadcast(e, {
			subject: 'Notice',
			html: 'x',
			audience: { includeNotOptedIn: true }
		});
		expect(recipientCids(jobs)).toEqual(['1', '2', '3']);
	});

	it('filters by membership and rating', async () => {
		mockUpstreams({ members: roster() });
		const { env: e, jobs } = envWithCapturedQueue(env);

		await createBroadcast(e, { subject: 'V', html: 'x', audience: { membership: ['visit'] } });
		await createBroadcast(e, {
			subject: 'C1',
			html: 'x',
			audience: { ratings: ['C1'], includeNotOptedIn: true }
		});
		expect(jobs.map((job) => job.recipients.map((r) => r.cid))).toEqual([['3'], ['2']]);
	});

	it('excludes unsubscribed and inactive members', async () => {
		const upstream = { members: roster() };
		mockUpstreams(upstream);
		const { env: e, jobs } = envWithCapturedQueue(env);
		await createBroadcast(e, { subject: 'first', html: 'x' });
		await env.DB.prepare("UPDATE members SET unsubscribed_at = 1 WHERE cid = '1'").run();
		upstream.members = upstream.members.filter((m) => m.cid !== 3);
		jobs.length = 0;

		await expect(createBroadcast(e, { subject: 'second', html: 'x' })).rejects.toThrow(
			'No roster members match this audience'
		);
	});

	it('uses the last synced roster when VATUSA is down', async () => {
		const upstream = { members: roster() } as Parameters<typeof mockUpstreams>[0];
		mockUpstreams(upstream);
		const { env: e, jobs } = envWithCapturedQueue(env);
		await createBroadcast(e, { subject: 'first', html: 'x' });
		jobs.length = 0;
		upstream.response = new Response('down', { status: 503 });
		vi.spyOn(console, 'warn').mockImplementation(() => {});

		expect((await createBroadcast(e, { subject: 'second', html: 'x' })).recipientCount).toBe(2);
	});

	it('splits large rosters into jobs of 50 recipients', async () => {
		mockUpstreams({ members: Array.from({ length: 120 }, (_, i) => makeMember({ cid: i + 1 })) });
		const { env: e, jobs } = envWithCapturedQueue(env);

		await createBroadcast(e, { subject: 'Big', html: 'x' });
		expect(jobs.map((job) => job.recipients.length)).toEqual([50, 50, 20]);
	});

	it.each([
		[{ subject: '  ', html: 'x' }, 'Subject is required'],
		[{ subject: 'ok', html: ' ' }, 'HTML body is required']
	])('rejects %o', async (request, message) => {
		const { env: e, jobs } = envWithCapturedQueue(env);
		await expect(createBroadcast(e, request)).rejects.toThrow(message);
		expect(jobs).toHaveLength(0);
	});
});

describe('consumeEmailJobs', () => {
	async function queueBroadcast(
		request: Parameters<typeof createBroadcast>[1] = {
			subject: 'Hello',
			html: '<p>Hi {{firstName}}</p>',
			text: 'Hi {{firstName}}'
		}
	) {
		const { env: e, jobs } = envWithCapturedQueue(env);
		const { broadcastId } = await createBroadcast(e, request);
		return { broadcastId, jobs };
	}

	it('sends one personalised email per recipient with unsubscribe links, and records them', async () => {
		const upstream = mockUpstreams({ members: roster() });
		const { broadcastId, jobs } = await queueBroadcast();
		const { batch, messages } = makeBatch(jobs);

		await consumeEmailJobs(batch, env);

		expect(messages[0]!.ack).toHaveBeenCalledOnce();
		const emails = upstream.resendCalls[0]!.emails;
		expect(emails.map((email) => email.to[0]).sort()).toEqual([
			'ada@example.com',
			'member3@example.com'
		]);
		const ada = emails.find((email) => email.to[0] === 'ada@example.com')!;
		expect(ada.from).toBe('Indy Center <noreply@flyindycenter.com>');
		expect(ada.html).toContain('<p>Hi Ada</p>');
		expect(ada.html).toMatch(/<a href="https:\/\/email\.test\/unsubscribe\?cid=1&token=[\w-]+">/);
		expect(ada.text).toMatch(/^Hi Ada\n\n--\nUnsubscribe: https:\/\/email\.test\/unsubscribe/);
		expect(ada.headers['List-Unsubscribe-Post']).toBe('List-Unsubscribe=One-Click');
		expect(await getBroadcastStatus(env, broadcastId)).toMatchObject({
			sent: 2,
			failed: 0,
			pending: 0
		});
	});

	it('HTML-escapes names and puts the footer inside <body>', async () => {
		const upstream = mockUpstreams({ members: [makeMember({ cid: 1, fname: '<b>Eve</b>' })] });
		const { jobs } = await queueBroadcast({
			subject: 's',
			html: '<html><body>Hi {{firstName}}</body></html>'
		});

		await consumeEmailJobs(makeBatch(jobs).batch, env);

		const html = upstream.resendCalls[0]!.emails[0]!.html;
		expect(html).toContain('Hi &lt;b&gt;Eve&lt;/b&gt;');
		expect(html).toMatch(/Unsubscribe<\/a><\/p><\/body><\/html>$/);
	});

	it("retries a rate-limited batch after the provider's retry-after", async () => {
		const upstream = mockUpstreams({ members: roster() });
		const { broadcastId, jobs } = await queueBroadcast();
		upstream.setResend(
			() => new Response('slow down', { status: 429, headers: { 'retry-after': '7' } })
		);
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { batch, messages } = makeBatch(jobs);

		await consumeEmailJobs(batch, env);

		expect(messages[0]!.retry).toHaveBeenCalledWith({ delaySeconds: 7 });
		expect(messages[0]!.ack).not.toHaveBeenCalled();
		expect(await getBroadcastStatus(env, broadcastId)).toMatchObject({ sent: 0, pending: 2 });
	});

	it('backs off on provider server errors', async () => {
		const upstream = mockUpstreams({ members: roster() });
		const { jobs } = await queueBroadcast();
		upstream.setResend(() => new Response('oops', { status: 500 }));
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { batch, messages } = makeBatch(jobs, 2);

		await consumeEmailJobs(batch, env);
		expect(messages[0]!.retry).toHaveBeenCalledWith({ delaySeconds: 60 });
	});

	it('records a rejected batch as failed and does not retry it', async () => {
		const upstream = mockUpstreams({ members: roster() });
		const { broadcastId, jobs } = await queueBroadcast();
		upstream.setResend(() => new Response('domain not verified', { status: 403 }));
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { batch, messages } = makeBatch(jobs);

		await consumeEmailJobs(batch, env);

		expect(messages[0]!.ack).toHaveBeenCalledOnce();
		expect(messages[0]!.retry).not.toHaveBeenCalled();
		expect(await getBroadcastStatus(env, broadcastId)).toMatchObject({ failed: 2, pending: 0 });
	});

	it('alerts staff once per batch about rejected emails', async () => {
		const upstream = mockUpstreams({ members: roster() });
		const { jobs } = await queueBroadcast();
		upstream.setResend(() => new Response('domain not verified', { status: 403 }));
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { env: e, alerts } = envWithLarry(env);

		await consumeEmailJobs(makeBatch(jobs).batch, e);

		expect(alerts).toHaveLength(1);
		expect(alerts[0]!.embeds![0]!.description).toBe(
			'"Hello" to 2 recipient(s) rejected by the email provider: Resend 403: domain not verified'
		);
	});

	it('alerts staff on the last retry before the dead letter queue, not before', async () => {
		const upstream = mockUpstreams({ members: roster() });
		const { jobs } = await queueBroadcast();
		upstream.setResend(() => new Response('oops', { status: 500 }));
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { env: e, alerts } = envWithLarry(env);

		await consumeEmailJobs(makeBatch(jobs, 5).batch, e);
		expect(alerts).toHaveLength(0);

		await consumeEmailJobs(makeBatch(jobs, 6).batch, e);
		expect(alerts).toHaveLength(1);
		expect(alerts[0]!.embeds![0]!.description).toMatch(
			/^"Hello" to 2 recipient\(s\) still failing after 6 attempts; it goes to the dead letter queue \(email-dlq\)/
		);
	});

	it('sends no alert when everything is delivered', async () => {
		mockUpstreams({ members: roster() });
		const { jobs } = await queueBroadcast();
		const { env: e, alerts } = envWithLarry(env);

		await consumeEmailJobs(makeBatch(jobs).batch, e);
		expect(alerts).toHaveLength(0);
	});

	it('never re-sends to someone already sent to when a message is redelivered', async () => {
		const upstream = mockUpstreams({ members: roster() });
		const { jobs } = await queueBroadcast();

		await consumeEmailJobs(makeBatch(jobs).batch, env);
		const { batch, messages } = makeBatch(jobs, 2);
		await consumeEmailJobs(batch, env);

		expect(upstream.resendCalls).toHaveLength(1);
		expect(messages[0]!.ack).toHaveBeenCalledOnce();
	});

	it('skips members who unsubscribed after the broadcast was queued', async () => {
		const upstream = mockUpstreams({ members: roster() });
		const { jobs } = await queueBroadcast();
		await env.DB.prepare("UPDATE members SET unsubscribed_at = 1 WHERE cid = '1'").run();

		await consumeEmailJobs(makeBatch(jobs).batch, env);
		expect(upstream.resendCalls[0]!.emails.map((email) => email.to[0])).toEqual([
			'member3@example.com'
		]);
	});

	it('uses the same idempotency key when a batch is retried', async () => {
		const upstream = mockUpstreams({ members: roster() });
		const { jobs } = await queueBroadcast();
		const keys: (string | null)[] = [];
		upstream.setResend((emails, request) => {
			keys.push(request.headers.get('idempotency-key'));
			return new Response('oops', { status: 500 });
		});
		vi.spyOn(console, 'warn').mockImplementation(() => {});

		await consumeEmailJobs(makeBatch(jobs).batch, env);
		await consumeEmailJobs(makeBatch(jobs, 2).batch, env);

		expect(keys).toHaveLength(2);
		expect(keys[0]).toMatch(/^[0-9a-f]{64}$/);
		expect(keys[1]).toBe(keys[0]);
	});

	it('drops jobs for a broadcast that no longer exists', async () => {
		mockUpstreams({ members: [] });
		vi.spyOn(console, 'error').mockImplementation(() => {});
		const { batch, messages } = makeBatch([
			{ broadcastId: 'missing', recipients: [{ cid: '1', email: 'a@b.c', firstName: 'A' }] }
		]);

		await consumeEmailJobs(batch, env);
		expect(messages[0]!.ack).toHaveBeenCalledOnce();
	});
});

describe('getBroadcastStatus', () => {
	it('returns null for an unknown broadcast', async () => {
		expect(await getBroadcastStatus(env, 'nope')).toBeNull();
	});
});
