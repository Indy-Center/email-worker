import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { unsubscribeUrl } from '../src/unsubscribe';

async function unsubscribedAt(cid: string) {
	const row = await env.DB.prepare('SELECT unsubscribed_at FROM members WHERE cid = ?')
		.bind(cid)
		.first<{ unsubscribed_at: number | null }>();
	return row?.unsubscribed_at;
}

beforeEach(async () => {
	await env.DB.prepare(
		`INSERT INTO members (cid, first_name, last_name, email, rating, membership, updated_at)
		VALUES ('42', 'Ada', 'L', 'ada@example.com', 'S2', 'home', 0)`
	).run();
});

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
