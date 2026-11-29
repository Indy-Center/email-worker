import type { ChannelSend } from '@indy-center/indy-larry-worker';
import { vi } from 'vitest';
import type { EmailJob } from '../../src/broadcasts';
import type { CommunityRecipient, CommunityRecipients } from '../../src/recipients';

export function makeRecipient(
	overrides: Partial<CommunityRecipient> & { cid: string }
): CommunityRecipient {
	return {
		firstName: `First${overrides.cid}`,
		email: `member${overrides.cid}@example.com`,
		rating: 'S2',
		...overrides
	};
}

/**
 * An env whose COMMUNITY answers `getBroadcastRecipients()` from `roster`: its `recipients` and
 * `withoutEmail`, or throws `roster.error` if set. Mutate `roster` between calls to change it.
 */
export function envWithCommunity(
	env: Cloudflare.Env,
	roster: { recipients: CommunityRecipient[]; withoutEmail?: number; error?: Error }
) {
	const calls: number[] = [];
	const community = {
		async getBroadcastRecipients(): Promise<CommunityRecipients> {
			calls.push(Date.now());
			if (roster.error) throw roster.error;
			const withoutEmail = roster.withoutEmail ?? 0;
			return {
				recipients: roster.recipients,
				rosterSize: roster.recipients.length + withoutEmail,
				withoutEmail
			};
		}
	};
	return { env: { ...env, COMMUNITY: community } as unknown as Cloudflare.Env, calls };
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
 * Stubs global fetch so Resend calls go to `onResend` (default: success). Returns the recorded
 * Resend calls.
 */
export function mockResend() {
	const resendCalls: { emails: ResendEmail[]; idempotencyKey: string | null }[] = [];
	let onResend: ResendHandler = (emails) =>
		Response.json({ data: emails.map((_, i) => ({ id: `re_${resendCalls.length}_${i}` })) });

	vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
		const request = new Request(input, init);
		const url = new URL(request.url);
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
