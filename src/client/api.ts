// src/client/api.ts
import type { BroadcastRequest, BroadcastResult, BroadcastStatus } from './types';

/**
 * Public RPC surface of the email worker, version 1.0.0.
 *
 * The worker class (`Email` in `src/index.ts`) may have additional methods that aren't exposed
 * here; those are callable at runtime but not visible to typed consumers, by design.
 */
export interface EmailRpc extends Rpc.WorkerEntrypointBranded {
	/**
	 * Queue an email to every roster member matching the audience who has an email on their
	 * community-website account and hasn't unsubscribed. The roster is read from community-website
	 * at call time. Resolves once queued, not once sent; follow progress with `getBroadcast`.
	 *
	 * Throws if the subject or HTML body is empty, if community-website can't be reached, or if
	 * nobody matches the audience.
	 */
	broadcast(request: BroadcastRequest): Promise<BroadcastResult>;

	/** Delivery progress for a broadcast, or `null` for an unknown ID. */
	getBroadcast(broadcastId: string): Promise<BroadcastStatus | null>;
}

/**
 * Convenience type for the Cloudflare service-binding declaration. Consumers write
 * `EMAIL: EmailBinding` in their `Env` rather than repeating `Service<EmailRpc>`.
 *
 * Note: `Service<>` is a global ambient type provided by `@cloudflare/workers-types`.
 */
export type EmailBinding = Service<EmailRpc>;
