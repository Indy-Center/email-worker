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
						// No alerts unless a test asks for them with envWithLarry
						ALERT_CHANNEL: '',
						RESEND_API_KEY: 'test-resend-key',
						UNSUBSCRIBE_SECRET: 'test-unsubscribe-secret'
					},
					// A queue with no consumer, so RPC tests don't trigger background sends.
					// Consumer behaviour is tested by calling consumeEmailJobs directly.
					queueProducers: { EMAIL_QUEUE: 'email-queue-test' },
					queueConsumers: {},
					workers: [
						{
							name: 'community-website',
							modules: true,
							compatibilityDate: '2026-08-01',
							script: `
									import { WorkerEntrypoint } from 'cloudflare:workers';
									export default { fetch: () => new Response('community-website') };
									export class CommunityRpc extends WorkerEntrypoint {
										getBroadcastRecipients() {
											return {
												recipients: [
													{ cid: '1', firstName: 'Ada', email: 'ada@example.com', rating: 'S2' },
													{ cid: '2', firstName: 'Bob', email: 'bob@example.com', rating: 'C1' }
												],
												rosterSize: 3,
												withoutEmail: 1
											};
										}
									}
								`
						}
					],
					serviceBindings: {
						EMAIL: kCurrentWorker,
						// Larry isn't running in tests; alert tests pass a fake LARRY instead
						LARRY: () => new Response('no Larry in tests', { status: 503 }),
						// A fake community-website with a real CommunityRpc entrypoint, for the RPC tests.
						// Domain tests pass their own COMMUNITY via envWithCommunity instead.
						COMMUNITY: { name: 'community-website', entrypoint: 'CommunityRpc' }
					}
				}
			})
		],
		test: {
			setupFiles: ['./test/helpers/apply-migrations.ts']
		}
	};
});
