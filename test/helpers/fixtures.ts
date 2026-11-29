import type { ChannelSend } from '@indy-center/indy-larry-worker';
import { vi } from 'vitest';
import type { EmailJob } from '../../src/broadcasts';

export type RosterMember = {
	cid: number;
	fname: string;
	lname: string;
	email: string | null;
	rating_short: string;
	membership: string;
	flag_homecontroller: boolean;
	flag_broadcastOptedIn: string | number | boolean | null;
};

export function makeMember(overrides: Partial<RosterMember> & { cid: number }): RosterMember {
	return {
		fname: `First${overrides.cid}`,
		lname: `Last${overrides.cid}`,
		email: `member${overrides.cid}@example.com`,
		rating_short: 'S2',
		membership: 'home',
		flag_homecontroller: true,
		flag_broadcastOptedIn: 1,
		...overrides
	};
}

type ResendHandler = (emails: ResendEmail[], request: Request) => Response | Promise<Response>;

export type ResendEmail = {
	from: string;
	to: string[];
	subject: string;
	html: string;
	text?: string;
	headers: Record<string, string>;
};

/**
 * Stubs global fetch: VATUSA serves `roster.members` (or `roster.response` if set), Resend
 * calls go to `onResend` (default: success). Returns the recorded Resend calls.
 */
export function mockUpstreams(roster: { members: RosterMember[]; response?: Response }) {
	const resendCalls: { emails: ResendEmail[]; idempotencyKey: string | null }[] = [];
	const vatusaCalls: string[] = [];
	let onResend: ResendHandler = (emails) =>
		Response.json({ data: emails.map((_, i) => ({ id: `re_${resendCalls.length}_${i}` })) });

	vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		const request = new Request(input, init);
		const url = new URL(request.url);
		if (url.hostname === 'api.vatusa.net') {
			vatusaCalls.push(request.url);
			return roster.response?.clone() ?? Response.json({ data: roster.members });
		}
		if (url.hostname === 'api.resend.com') {
			const emails = (await request.json()) as ResendEmail[];
			const response = await onResend(emails, request);
			if (response.ok) {
				resendCalls.push({ emails, idempotencyKey: request.headers.get('idempotency-key') });
			}
			return response;
		}
		throw new Error(`unexpected fetch to ${request.url}`);
	});

	return {
		resendCalls,
		vatusaCalls,
		setResend(handler: ResendHandler) {
			onResend = handler;
		}
	};
}

export type FakeMessage = {
	id: string;
	body: EmailJob;
	attempts: number;
	ack: ReturnType<typeof vi.fn>;
	retry: ReturnType<typeof vi.fn>;
};

export function makeBatch(jobs: EmailJob[], attempts = 1) {
	const messages: FakeMessage[] = jobs.map((body, i) => ({
		id: `msg-${i}`,
		body,
		attempts,
		ack: vi.fn(),
		retry: vi.fn()
	}));
	return { batch: { messages } as unknown as MessageBatch<EmailJob>, messages };
}

/** An env whose EMAIL_QUEUE records jobs instead of sending them. */
export function envWithCapturedQueue(env: Cloudflare.Env) {
	const jobs: EmailJob[] = [];
	const queue = {
		async send(body: EmailJob) {
			jobs.push(body);
		},
		async sendBatch(messages: Iterable<MessageSendRequest<EmailJob>>) {
			for (const message of messages) jobs.push(message.body);
		}
	};
	return { env: { ...env, EMAIL_QUEUE: queue } as unknown as Cloudflare.Env, jobs };
}

/** An env whose LARRY records the alerts it's asked to post to `channel`. */
export function envWithLarry(env: Cloudflare.Env, channel = 'tech-alerts') {
	const alerts: ChannelSend[] = [];
	const larry = {
		async enqueue(request: ChannelSend) {
			alerts.push(request);
		}
	};
	return {
		env: { ...env, LARRY: larry, ALERT_CHANNEL: channel } as unknown as Cloudflare.Env,
		alerts
	};
}
