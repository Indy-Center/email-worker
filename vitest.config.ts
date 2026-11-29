import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-pool-workers';
import { kCurrentWorker } from 'miniflare';
import { defineConfig } from 'vitest/config';

export default defineConfig(async () => {
	const migrations = await readD1Migrations(
		fileURLToPath(new URL('src/migrations', import.meta.url))
	);

	return {
		plugins: [
			cloudflareTest({
				wrangler: { configPath: './wrangler.jsonc' },
				miniflare: {
					bindings: {
						TEST_MIGRATIONS: migrations,
						PUBLIC_BASE_URL: 'https://email.test',
						VATUSA_API_KEY: 'test-vatusa-key',
						RESEND_API_KEY: 'test-resend-key',
						UNSUBSCRIBE_SECRET: 'test-unsubscribe-secret'
					},
					// A queue with no consumer, so RPC tests don't trigger background sends.
					// Consumer behaviour is tested by calling consumeEmailJobs directly.
					queueProducers: { EMAIL_QUEUE: 'email-queue-test' },
					queueConsumers: {},
					serviceBindings: {
						EMAIL: kCurrentWorker,
						// Larry isn't running in tests; alert tests pass a fake LARRY instead
						LARRY: () => new Response('no Larry in tests', { status: 503 })
					}
				}
			})
		],
		test: {
			setupFiles: ['./test/helpers/apply-migrations.ts']
		}
	};
});
