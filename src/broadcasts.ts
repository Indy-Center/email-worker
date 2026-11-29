import { alertStaff } from './alerts';
import { sendBatch, type OutgoingEmail } from './mailer';
import { fetchRecipients } from './recipients';
import { escapeHtml, unsubscribeUrl } from './unsubscribe';
import type { BroadcastRequest, BroadcastResult, BroadcastStatus } from './client/types';

const RECIPIENTS_PER_JOB = 50;
const QUEUE_SEND_BATCH_LIMIT = 100;
const DELAY_BETWEEN_SENDS_MS = 600;
// Matches max_retries in wrangler.jsonc: past this many retries a job goes to the dead letter queue
const QUEUE_MAX_RETRIES = 5;

export type Recipient = { cid: string; email: string; firstName: string };

/** Body of a message on email-queue: one provider batch call's worth of recipients. */
export type EmailJob = {
	broadcastId: string;
	recipients: Recipient[];
};

type Broadcast = {
	id: string;
	subject: string;
	html: string;
	text: string | null;
};

export async function createBroadcast(
	env: Cloudflare.Env,
	request: BroadcastRequest
): Promise<BroadcastResult> {
	const subject = request.subject?.trim();
	if (!subject) throw new Error('Subject is required');
	if (!request.html?.trim()) throw new Error('HTML body is required');

	// Asked fresh every time; if community-website is down the broadcast fails and the caller sees why
	const roster = await fetchRecipients(env);

	const audience = request.audience ?? {};
	const ratings = audience.ratings?.length ? new Set(audience.ratings) : null;
	const matching = roster.recipients.filter((r) => !ratings || ratings.has(r.rating));

	const unsubscribed = await unsubscribedCids(
		env,
		matching.map((r) => r.cid)
	);
	const recipients: Recipient[] = matching
		.filter((r) => !unsubscribed.has(r.cid))
		.map(({ cid, email, firstName }) => ({ cid, email, firstName }));

	if (recipients.length === 0) {
		throw new Error('No roster members match this audience');
	}

	const broadcastId = crypto.randomUUID();
	await env.DB.prepare(
		`INSERT INTO broadcasts (id, subject, html, text, audience, requested_by, recipient_count, created_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
	)
		.bind(
			broadcastId,
			subject,
			request.html,
			request.text ?? null,
			JSON.stringify(audience),
			request.requestedBy ?? null,
			recipients.length,
			Date.now()
		)
		.run();

	const jobs = chunk(recipients, RECIPIENTS_PER_JOB).map((batch) => ({
		body: { broadcastId, recipients: batch } satisfies EmailJob
	}));
	for (const messages of chunk(jobs, QUEUE_SEND_BATCH_LIMIT)) {
		await env.EMAIL_QUEUE.sendBatch(messages);
	}

	console.log(
		`broadcast ${broadcastId} queued for ${recipients.length} recipients (${roster.withoutEmail} on the roster without an email)`
	);
	return {
		broadcastId,
		recipientCount: recipients.length,
		withoutEmail: roster.withoutEmail
	};
}

/** Which of `cids` have unsubscribed. */
async function unsubscribedCids(env: Cloudflare.Env, cids: string[]) {
	const { results } = await env.DB.prepare(
		'SELECT cid FROM unsubscribes WHERE cid IN (SELECT value FROM json_each(?))'
	)
		.bind(JSON.stringify(cids))
		.all<{ cid: string }>();
	return new Set(results.map((row) => row.cid));
}

export async function getBroadcastStatus(
	env: Cloudflare.Env,
	broadcastId: string
): Promise<BroadcastStatus | null> {
	const row = await env.DB.prepare(
		`SELECT b.id, b.subject, b.recipient_count AS recipientCount, b.created_at AS createdAt,
			COALESCE(SUM(d.status = 'sent'), 0) AS sent,
			COALESCE(SUM(d.status = 'failed'), 0) AS failed
		FROM broadcasts b LEFT JOIN deliveries d ON d.broadcast_id = b.id
		WHERE b.id = ? GROUP BY b.id`
	)
		.bind(broadcastId)
		.first<{
			id: string;
			subject: string;
			recipientCount: number;
			createdAt: number;
			sent: number;
			failed: number;
		}>();
	if (!row) return null;

	return {
		broadcastId: row.id,
		subject: row.subject,
		recipientCount: row.recipientCount,
		sent: row.sent,
		failed: row.failed,
		pending: Math.max(0, row.recipientCount - row.sent - row.failed),
		createdAt: new Date(row.createdAt)
	};
}

/** Queue consumer: sends each job as one provider batch call, skipping anyone already handled. */
export async function consumeEmailJobs(
	batch: MessageBatch<EmailJob>,
	env: Cloudflare.Env
): Promise<void> {
	const broadcasts = new Map<string, Broadcast | null>();
	// What staff need to act on, sent as one alert once the batch is handled
	const problems: string[] = [];

	for (const [index, message] of batch.messages.entries()) {
		if (index > 0) await sleep(DELAY_BETWEEN_SENDS_MS);

		const job = message.body;

		if (!broadcasts.has(job.broadcastId)) {
			broadcasts.set(
				job.broadcastId,
				await env.DB.prepare('SELECT id, subject, html, text FROM broadcasts WHERE id = ?')
					.bind(job.broadcastId)
					.first<Broadcast>()
			);
		}
		const broadcast = broadcasts.get(job.broadcastId);
		if (!broadcast) {
			console.error(`dropping email job for unknown broadcast ${job.broadcastId}`);
			message.ack();
			continue;
		}

		// Skip anyone already sent to (a retried message) or who unsubscribed since it was queued
		const { results: eligible } = await env.DB.prepare(
			`SELECT value AS cid FROM json_each(?1)
			WHERE value NOT IN (SELECT cid FROM unsubscribes)
				AND value NOT IN (SELECT cid FROM deliveries WHERE broadcast_id = ?2 AND status = 'sent')`
		)
			.bind(JSON.stringify(job.recipients.map((r) => r.cid)), job.broadcastId)
			.all<{ cid: string }>();
		const eligibleCids = new Set(eligible.map((row) => row.cid));
		const recipients = job.recipients.filter((r) => eligibleCids.has(r.cid));

		if (recipients.length === 0) {
			message.ack();
			continue;
		}

		const emails = await Promise.all(recipients.map((r) => buildEmail(env, broadcast, r)));
		const idempotencyKey = await sha256(
			`${job.broadcastId}:${recipients.map((r) => r.cid).join(',')}`
		);
		const outcome = await sendBatch(env, emails, idempotencyKey);

		const what = `"${broadcast.subject}" to ${recipients.length} recipient(s)`;
		if (outcome.ok) {
			await recordDeliveries(env, job.broadcastId, recipients, 'sent', outcome.ids);
			message.ack();
		} else if (outcome.retryable) {
			console.warn(
				`email batch for ${job.broadcastId} failed (attempt ${message.attempts}), retrying: ${outcome.error}`
			);
			if (message.attempts > QUEUE_MAX_RETRIES) {
				problems.push(
					`${what} still failing after ${message.attempts} attempts; it goes to the dead letter queue (email-dlq): ${clip(outcome.error)}`
				);
			}
			message.retry({ delaySeconds: outcome.retryAfterSeconds ?? 30 * message.attempts });
		} else {
			console.error(`email batch for ${job.broadcastId} rejected: ${outcome.error}`);
			await recordDeliveries(env, job.broadcastId, recipients, 'failed', [], outcome.error);
			problems.push(`${what} rejected by the email provider: ${clip(outcome.error)}`);
			message.ack();
		}
	}

	await alertStaff(env, 'Broadcast emails failed', problems);
}

function clip(text: string) {
	return text.length > 300 ? `${text.slice(0, 300)}…` : text;
}

async function buildEmail(
	env: Cloudflare.Env,
	broadcast: Broadcast,
	recipient: Recipient
): Promise<OutgoingEmail> {
	const unsubscribe = await unsubscribeUrl(env, recipient.cid);
	const footerHtml = `<hr style="margin-top:32px;border:none;border-top:1px solid #ddd">
<p style="font-size:12px;color:#666">You're receiving this because you're on the ${escapeHtml(env.FACILITY_NAME)} roster.
<a href="${unsubscribe}">Unsubscribe</a></p>`;

	const html = broadcast.html.replaceAll('{{firstName}}', escapeHtml(recipient.firstName));
	const text = broadcast.text?.replaceAll('{{firstName}}', recipient.firstName);

	return {
		to: recipient.email,
		subject: broadcast.subject,
		html: html.includes('</body>')
			? html.replace('</body>', `${footerHtml}</body>`)
			: `${html}${footerHtml}`,
		text: text ? `${text}\n\n--\nUnsubscribe: ${unsubscribe}` : undefined,
		headers: {
			'List-Unsubscribe': `<${unsubscribe}>`,
			'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click'
		}
	};
}

async function recordDeliveries(
	env: Cloudflare.Env,
	broadcastId: string,
	recipients: Recipient[],
	status: 'sent' | 'failed',
	providerIds: (string | null)[],
	error: string | null = null
) {
	const statement = env.DB.prepare(
		`INSERT INTO deliveries (broadcast_id, cid, status, provider_id, error, updated_at)
		VALUES (?, ?, ?, ?, ?, ?)
		ON CONFLICT (broadcast_id, cid) DO UPDATE SET
			status = excluded.status,
			provider_id = excluded.provider_id,
			error = excluded.error,
			updated_at = excluded.updated_at`
	);
	const now = Date.now();
	await env.DB.batch(
		recipients.map((r, i) =>
			statement.bind(broadcastId, r.cid, status, providerIds[i] ?? null, error, now)
		)
	);
}

function chunk<T>(items: T[], size: number): T[][] {
	const chunks: T[][] = [];
	for (let i = 0; i < items.length; i += size) chunks.push(items.slice(i, i + size));
	return chunks;
}

async function sha256(value: string) {
	const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
	return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function sleep(ms: number) {
	return new Promise((resolve) => setTimeout(resolve, ms));
}
