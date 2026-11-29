import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, beforeEach } from 'vitest';

beforeAll(async () => {
	await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
});

beforeEach(async () => {
	await env.DB.batch(
		['unsubscribes', 'broadcasts', 'deliveries'].map((table) =>
			env.DB.prepare(`DELETE FROM ${table}`)
		)
	);
});
