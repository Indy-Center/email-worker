import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { unsubscribeUrl } from '../src/unsubscribe';

async function unsubscribedAt(cid: string) {
	const row = await env.DB.prepare('SELECT unsubscribed_at FROM unsubscribes WHERE cid = ?')
		.bind(cid)
		.first<{ unsubscribed_at: number }>();
	return row?.unsubscribed_at ?? null;
}

describe('GET /healthz', () => {
	it('responds ok', async () => {
		const res = await env.EMAIL.fetch('https://email.test/healthz');
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ ok: true });
	});
});

describe('/unsubscribe', () => {
	it('GET shows a confirmation form without unsubscribing', async () => {
		const res = await env.EMAIL.fetch(await unsubscribeUrl(env, '42'));

		expect(res.status).toBe(200);
		expect(await res.text()).toContain('<form method="post">');
		expect(await unsubscribedAt('42')).toBeNull();
	});

	it('POST unsubscribes (also covers one-click from the mail client)', async () => {
		const res = await env.EMAIL.fetch(await unsubscribeUrl(env, '42'), {
			method: 'POST',
			body: 'List-Unsubscribe=One-Click'
		});

		expect(res.status).toBe(200);
		expect(await unsubscribedAt('42')).toEqual(expect.any(Number));
	});

	it('keeps the first unsubscribe time when the link is used twice', async () => {
		const url = await unsubscribeUrl(env, '42');
		await env.EMAIL.fetch(url, { method: 'POST' });
		const first = await unsubscribedAt('42');
		await new Promise((resolve) => setTimeout(resolve, 5));
		const res = await env.EMAIL.fetch(url, { method: 'POST' });

		expect(res.status).toBe(200);
		expect(await unsubscribedAt('42')).toBe(first);
	});

	it('rejects a forged token', async () => {
		const url = (await unsubscribeUrl(env, '42')).replace(/token=[^&]+/, 'token=forged');
		const res = await env.EMAIL.fetch(url, { method: 'POST' });

		expect(res.status).toBe(400);
		expect(await unsubscribedAt('42')).toBeNull();
	});

	it("rejects one member's token used for another member", async () => {
		const url = (await unsubscribeUrl(env, '7')).replace('cid=7', 'cid=42');
		const res = await env.EMAIL.fetch(url, { method: 'POST' });

		expect(res.status).toBe(400);
		expect(await unsubscribedAt('42')).toBeNull();
	});

	it('rejects a link with no token', async () => {
		const res = await env.EMAIL.fetch('https://email.test/unsubscribe?cid=42');
		expect(res.status).toBe(400);
	});
});

describe('other routes', () => {
	it('404s', async () => {
		const res = await env.EMAIL.fetch('https://email.test/admin');
		expect(res.status).toBe(404);
	});
});
