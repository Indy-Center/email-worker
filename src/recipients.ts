// Who a broadcast can go to, asked of community-website at send time over the COMMUNITY binding.
// Nothing about recipients is stored here beyond unsubscribes and the delivery log.

/** One controller on the roster with the email on their community-website account. */
export type CommunityRecipient = {
	cid: string;
	/** Their preferred name if they set one, else their first name. */
	firstName: string;
	email: string;
	/** ATC rating's short code, e.g. `S3`. */
	rating: string;
};

export type CommunityRecipients = {
	recipients: CommunityRecipient[];
	/** Everyone on community-website's roster copy. */
	rosterSize: number;
	/** Roster members who have never signed in to community-website, so have no email on file. */
	withoutEmail: number;
};

/**
 * What this Worker calls on community-website's `CommunityRpc` entrypoint. Declared here because
 * community-website doesn't publish a types package; keep it in step with
 * `src/lib/server/broadcastRecipients.ts` there.
 */
export interface CommunityRecipientsRpc {
	getBroadcastRecipients(): Promise<CommunityRecipients>;
}

/** The roster's recipients. Throws if community-website can't be reached or has none. */
export async function fetchRecipients(env: Cloudflare.Env): Promise<CommunityRecipients> {
	// `wrangler types` only knows the binding as a Fetcher
	const community = env.COMMUNITY as unknown as CommunityRecipientsRpc;
	const result = await community.getBroadcastRecipients();

	if (!result.recipients?.length) {
		throw new Error(
			`community-website returned no recipients (roster of ${result.rosterSize ?? 0}, ${result.withoutEmail ?? 0} without an email)`
		);
	}
	return result;
}
