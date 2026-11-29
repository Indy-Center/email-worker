declare namespace Cloudflare {
	interface Env {
		TEST_MIGRATIONS: import('cloudflare:test').D1Migration[];
		EMAIL: Service<import('../src/index').default>;
	}
}
