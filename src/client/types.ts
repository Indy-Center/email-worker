// src/client/types.ts

/**
 * Who a broadcast goes to. Everything is optional; `{}` means everyone on the roster.
 * Unsubscribed members are always excluded.
 */
export type Audience = {
	/** Short ratings to include, e.g. `['S1', 'S2']`. Defaults to all ratings. */
	ratings?: string[];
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
	/**
	 * Roster members (of any rating) left out because they've never signed in to
	 * community-website, so it has no email for them.
	 */
	withoutEmail: number;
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
