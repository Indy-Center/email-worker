import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { consumeEmailJobs, createBroadcast, getBroadcastStatus } from '../src/broadcasts';
import {
	envWithCapturedQueue,
	envWithCommunity,
	envWithLarry,
	makeBatch,
	makeRecipient,
	mockResend
} from './helpers/fixtures';
import type { CommunityRecipient } from '../src/recipients';

afterEach(() => {
	vi.restoreAllMocks();
});

const roster = () => [
	makeRecipient({ cid: '1', firstName: 'Ada', email: 'ada@example.com', rating: 'S2' }),
	makeRecipient({ cid: '2', firstName: 'Bob', rating: 'C1' }),
	makeRecipient({ cid: '3', firstName: 'Cy', rating: 'S3' })
];

/** The test env with a captured queue and a COMMUNITY answering from `recipients`. */
function setup(
	recipients: CommunityRecipient[] = roster(),
	extra: { withoutEmail?: number; error?: Error } = {}
) {
	const community = { recipients, ...extra };
	const { env: withCommunity } = envWithCommunity(env, community);
	const { env: e, jobs } = envWithCapturedQueue(withCommunity);
	return { env: e, jobs, community };
}

function recipientCids(jobs: { recipients: { cid: string }[] }[]) {
	return jobs.flatMap((job) => job.recipients.map((r) => r.cid)).sort();
}

async function unsubscribe(cid: string) {
	await env.DB.prepare('INSERT INTO unsubscribes (cid, unsubscribed_at) VALUES (?, 1)')
		.bind(cid)
		.run();
}

describe('createBroadcast', () => {
	it('defaults to everyone community-website returns', async () => {
		const { env: e, jobs } = setup(roster(), { withoutEmail: 4 });

		const result = await createBroadcast(e, { subject: 'Hello', html: '<p>Hi</p>' });
		expect(result).toMatchObject({ recipientCount: 3, withoutEmail: 4 });
		expect(recipientCids(jobs)).toEqual(['1', '2', '3']);
	});

	it('queues only cid, email and first name for each recipient', async () => {
		const { env: e, jobs } = setup([makeRecipient({ cid: '1', firstName: 'Ada' })]);

		await createBroadcast(e, { subject: 'Hello', html: 'x' });
		expect(jobs[0]!.recipients).toEqual([
			{ cid: '1', email: 'member1@example.com', firstName: 'Ada' }
		]);
	});

	it('filters by rating', async () => {
		const { env: e, jobs } = setup();

		await createBroadcast(e, { subject: 'C1', html: 'x', audience: { ratings: ['C1', 'S3'] } });
		expect(recipientCids(jobs)).toEqual(['2', '3']);
	});

	it('excludes unsubscribed members', async () => {
		const { env: e, jobs } = setup();
		await unsubscribe('1');

		await createBroadcast(e, { subject: 'Hello', html: 'x' });
		expect(recipientCids(jobs)).toEqual(['2', '3']);
	});

	it('throws when nobody matches the audience', async () => {
		const { env: e, jobs } = setup();

		await expect(
			createBroadcast(e, { subject: 'x', html: 'x', audience: { ratings: ['I1'] } })
		).rejects.toThrow('No roster members match this audience');
		expect(jobs).toHaveLength(0);
	});

	it('fails, queueing nothing, when community-website is down', async () => {
		const { env: e, jobs } = setup(roster(), { error: new Error('community-website is down') });

		await expect(createBroadcast(e, { subject: 'x', html: 'x' })).rejects.toThrow(
			'community-website is down'
		);
		expect(jobs).toHaveLength(0);
	});

	it('splits large rosters into jobs of 50 recipients', async () => {
		const { env: e, jobs } = setup(
			Array.from({ length: 120 }, (_, i) => makeRecipient({ cid: String(i + 1) }))
		);

		await createBroadcast(e, { subject: 'Big', html: 'x' });
		expect(jobs.map((job) => job.recipients.length)).toEqual([50, 50, 20]);
	});

	it.each([
		[{ subject: '  ', html: 'x' }, 'Subject is required'],
		[{ subject: 'ok', html: ' ' }, 'HTML body is required']
	])('rejects %o', async (request, message) => {
		const { env: e, jobs } = setup();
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
		},
		recipients: CommunityRecipient[] = roster().slice(0, 2)
	) {
		const { env: e, jobs } = setup(recipients);
		const { broadcastId } = await createBroadcast(e, request);
		return { broadcastId, jobs };
	}

	it('sends one personalised email per recipient with unsubscribe links, and records them', async () => {
		const upstream = mockResend();
		const { broadcastId, jobs } = await queueBroadcast();
		const { batch, messages } = makeBatch(jobs);

		await consumeEmailJobs(batch, env);

		expect(messages[0]!.ack).toHaveBeenCalledOnce();
		const emails = upstream.resendCalls[0]!.emails;
		expect(emails.map((email) => email.to[0]).sort()).toEqual([
			'ada@example.com',
			'member2@example.com'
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

	it('keeps no email address in the delivery log', async () => {
		mockResend();
		const { broadcastId, jobs } = await queueBroadcast();

		await consumeEmailJobs(makeBatch(jobs).batch, env);

		const { results } = await env.DB.prepare('SELECT * FROM deliveries WHERE broadcast_id = ?')
			.bind(broadcastId)
			.all();
		expect(results).toHaveLength(2);
		expect(JSON.stringify(results)).not.toContain('@');
	});

	it('HTML-escapes names and puts the footer inside <body>', async () => {
		const upstream = mockResend();
		const { jobs } = await queueBroadcast(
			{ subject: 's', html: '<html><body>Hi {{firstName}}</body></html>' },
			[makeRecipient({ cid: '1', firstName: '<b>Eve</b>' })]
		);

		await consumeEmailJobs(makeBatch(jobs).batch, env);

		const html = upstream.resendCalls[0]!.emails[0]!.html;
		expect(html).toContain('Hi &lt;b&gt;Eve&lt;/b&gt;');
		expect(html).toMatch(/Unsubscribe<\/a><\/p><\/body><\/html>$/);
	});

	it("retries a rate-limited batch after the provider's retry-after", async () => {
		const upstream = mockResend();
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
		const upstream = mockResend();
		const { jobs } = await queueBroadcast();
		upstream.setResend(() => new Response('oops', { status: 500 }));
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { batch, messages } = makeBatch(jobs, 2);

		await consumeEmailJobs(batch, env);
		expect(messages[0]!.retry).toHaveBeenCalledWith({ delaySeconds: 60 });
	});

	it('records a rejected batch as failed and does not retry it', async () => {
		const upstream = mockResend();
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
		const upstream = mockResend();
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
		const upstream = mockResend();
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
		mockResend();
		const { jobs } = await queueBroadcast();
		const { env: e, alerts } = envWithLarry(env);

		await consumeEmailJobs(makeBatch(jobs).batch, e);
		expect(alerts).toHaveLength(0);
	});

	it('never re-sends to someone already sent to when a message is redelivered', async () => {
		const upstream = mockResend();
		const { jobs } = await queueBroadcast();

		await consumeEmailJobs(makeBatch(jobs).batch, env);
		const { batch, messages } = makeBatch(jobs, 2);
		await consumeEmailJobs(batch, env);

		expect(upstream.resendCalls).toHaveLength(1);
		expect(messages[0]!.ack).toHaveBeenCalledOnce();
	});

	it('skips members who unsubscribed after the broadcast was queued', async () => {
		const upstream = mockResend();
		const { jobs } = await queueBroadcast();
		await unsubscribe('1');

		await consumeEmailJobs(makeBatch(jobs).batch, env);
		expect(upstream.resendCalls[0]!.emails.map((email) => email.to[0])).toEqual([
			'member2@example.com'
		]);
	});

	it('uses the same idempotency key when a batch is retried', async () => {
		const upstream = mockResend();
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
		mockResend();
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
