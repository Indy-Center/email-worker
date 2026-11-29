// src/client/api.ts
import type { BroadcastRequest, BroadcastResult, BroadcastStatus, RosterSyncResult } from './types';

/**
 * Public RPC surface of the email worker, version 1.0.0.
 *
 * The worker class (`Email` in `src/index.ts`) may have additional methods that aren't exposed
 * here; those are callable at runtime but not visible to typed consumers, by design.
 */
export interface EmailRpc extends Rpc.WorkerEntrypointBranded {
	/**
	 * Refresh the roster from VATUSA, then queue an email to every roster member matching the
	 * audience. Resolves once queued, not once sent; follow progress with `getBroadcast`.
	 *
	 * Throws if the subject or HTML body is empty, or if nobody matches the audience.
	 */
	broadcast(request: BroadcastRequest): Promise<BroadcastResult>;

	/** Delivery progress for a broadcast, or `null` for an unknown ID. */
	getBroadcast(broadcastId: string): Promise<BroadcastStatus | null>;

	/** Refresh the recipient list from VATUSA now instead of waiting for the hourly cron. */
	syncRoster(): Promise<RosterSyncResult>;
}

/**
 * Convenience type for the Cloudflare service-binding declaration. Consumers write
 * `EMAIL: EmailBinding` in their `Env` rather than repeating `Service<EmailRpc>`.
 *
 * Note: `Service<>` is a global ambient type provided by `@cloudflare/workers-types`.
 */
export type EmailBinding = Service<EmailRpc>;
