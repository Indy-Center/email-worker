// Email provider client. Everything provider-specific lives here, so switching away from
// Resend only means rewriting sendBatch.

const RESEND_BATCH_URL = 'https://api.resend.com/emails/batch';

export type OutgoingEmail = {
	to: string;
	subject: string;
	html: string;
	text?: string;
	headers: Record<string, string>;
};

export type SendOutcome =
	| { ok: true; ids: (string | null)[] }
	| { ok: false; retryable: boolean; retryAfterSeconds?: number; error: string };

/** Sends up to 100 emails in one request. */
export async function sendBatch(
	env: Cloudflare.Env,
	emails: OutgoingEmail[],
	idempotencyKey: string
): Promise<SendOutcome> {
	let response: Response;
	try {
		response = await fetch(RESEND_BATCH_URL, {
			method: 'POST',
			headers: {
				Authorization: `Bearer ${env.RESEND_API_KEY}`,
				'Content-Type': 'application/json',
				'Idempotency-Key': idempotencyKey
			},
			body: JSON.stringify(
				emails.map((email) => ({
					from: env.FROM_ADDRESS,
					to: [email.to],
					reply_to: env.REPLY_TO_ADDRESS || undefined,
					subject: email.subject,
					html: email.html,
					text: email.text,
					headers: email.headers
				}))
			)
		});
	} catch (error) {
		return { ok: false, retryable: true, error: `Network error: ${String(error)}` };
	}

	if (response.ok) {
		const body = (await response.json()) as { data?: { id: string }[] };
		return { ok: true, ids: emails.map((_, i) => body.data?.[i]?.id ?? null) };
	}

	const error = `Resend ${response.status}: ${await response.text()}`;
	if (response.status === 429 || response.status >= 500) {
		const retryAfter = Number(response.headers.get('retry-after'));
		return {
			ok: false,
			retryable: true,
			retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined,
			error
		};
	}
	return { ok: false, retryable: false, error };
}
