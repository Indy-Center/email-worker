// Signed, per-member unsubscribe links, so nobody can unsubscribe someone else by guessing a CID.

const encoder = new TextEncoder();

async function sign(secret: string, cid: string) {
	const key = await crypto.subtle.importKey(
		'raw',
		encoder.encode(secret),
		{ name: 'HMAC', hash: 'SHA-256' },
		false,
		['sign']
	);
	const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(`unsubscribe:${cid}`));
	return btoa(String.fromCharCode(...new Uint8Array(signature)))
		.replace(/\+/g, '-')
		.replace(/\//g, '_')
		.replace(/=+$/, '');
}

export async function unsubscribeUrl(env: Cloudflare.Env, cid: string) {
	const token = await sign(env.UNSUBSCRIBE_SECRET, cid);
	return `${env.PUBLIC_BASE_URL}/unsubscribe?cid=${encodeURIComponent(cid)}&token=${token}`;
}

async function verify(env: Cloudflare.Env, cid: string, token: string) {
	const expected = await sign(env.UNSUBSCRIBE_SECRET, cid);
	if (expected.length !== token.length) return false;
	let diff = 0;
	for (let i = 0; i < expected.length; i++) diff |= expected.charCodeAt(i) ^ token.charCodeAt(i);
	return diff === 0;
}

/**
 * GET shows a confirmation button (so link scanners in mail clients don't unsubscribe people);
 * POST unsubscribes. POST also covers RFC 8058 one-click unsubscribe from the mail client.
 */
export async function handleUnsubscribe(request: Request, env: Cloudflare.Env) {
	const url = new URL(request.url);
	const cid = url.searchParams.get('cid') ?? '';
	const token = url.searchParams.get('token') ?? '';

	if (!cid || !token || !(await verify(env, cid, token))) {
		return page(env, 'Invalid link', 'This unsubscribe link is invalid or incomplete.', 400);
	}

	if (request.method === 'POST') {
		await env.DB.prepare(
			'INSERT INTO unsubscribes (cid, unsubscribed_at) VALUES (?, ?) ON CONFLICT (cid) DO NOTHING'
		)
			.bind(cid, Date.now())
			.run();
		return page(
			env,
			'Unsubscribed',
			`You won't receive any more ${escapeHtml(env.FACILITY_NAME)} broadcast emails.`
		);
	}

	if (request.method === 'GET') {
		return page(
			env,
			'Unsubscribe',
			`Stop receiving ${escapeHtml(env.FACILITY_NAME)} broadcast emails?
			<form method="post"><button type="submit">Unsubscribe</button></form>`
		);
	}

	return new Response('Method not allowed', { status: 405 });
}

function page(env: Cloudflare.Env, title: string, body: string, status = 200) {
	const name = escapeHtml(env.FACILITY_NAME);
	return new Response(
		`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title} · ${name}</title>
<style>
	body { font-family: system-ui, sans-serif; max-width: 32rem; margin: 4rem auto; padding: 0 1rem; line-height: 1.5; }
	button { font: inherit; padding: 0.5rem 1rem; margin-top: 1rem; cursor: pointer; }
</style>
</head>
<body>
<h1>${title}</h1>
<p>${body}</p>
</body>
</html>`,
		{ status, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
	);
}

export function escapeHtml(value: string) {
	return value
		.replace(/&/g, '&amp;')
		.replace(/</g, '&lt;')
		.replace(/>/g, '&gt;')
		.replace(/"/g, '&quot;')
		.replace(/'/g, '&#39;');
}
