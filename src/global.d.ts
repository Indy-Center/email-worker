/// <reference path="../node_modules/@cloudflare/vitest-pool-workers/types/cloudflare-test.d.ts" />

// Secrets, set with `wrangler secret put` (see .dev.vars.example). `wrangler types` reads them
// from .dev.vars when present; declaring them here keeps CI typechecks working without it.
declare namespace Cloudflare {
	interface Env {
		VATUSA_API_KEY: string;
		RESEND_API_KEY: string;
		UNSUBSCRIBE_SECRET: string;
	}
}
