// src/client/types.ts

export type Membership = 'home' | 'visit';

/** Who a broadcast goes to. Everything is optional; `{}` means every opted-in roster member. */
export type Audience = {
	/** Defaults to both home and visiting controllers. */
	membership?: Membership[];
	/** Short ratings to include, e.g. `['S1', 'S2']`. Defaults to all ratings. */
	ratings?: string[];
	/**
	 * Also email members who haven't opted in to broadcasts on VATUSA. Defaults to `false`.
	 * Meant for mandatory facility notices; unsubscribed members are always excluded.
	 */
	includeNotOptedIn?: boolean;
};

export type BroadcastRequest = {
	subject: string;
	/** HTML body. `{{firstName}}` is replaced per recipient (HTML-escaped). */
	html: string;
	/** Optional plain-text body. `{{firstName}}` is replaced per recipient. */
	text?: string;
	audience?: Audience;
	/** CID of the staff member sending it, kept for the audit trail. */
	requestedBy?: string;
};

export type BroadcastResult = {
	broadcastId: string;
	recipientCount: number;
};

export type BroadcastStatus = {
	broadcastId: string;
	subject: string;
	recipientCount: number;
	sent: number;
	failed: number;
	pending: number;
	createdAt: Date;
};

export type RosterSyncResult = {
	members: number;
	withEmail: number;
	deactivated: number;
};
