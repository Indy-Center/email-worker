import { alertStaff } from './alerts';
import type { RosterSyncResult } from './client/types';

const VATUSA_API_BASE_URL = 'https://api.vatusa.net';
const LAST_SYNC_KEY = 'last_roster_sync';

// Only the fields we use. Emails are only returned when the request carries the facility API key.
type VatusaRosterMember = {
	cid: number;
	fname: string;
	lname: string;
	email: string | null;
	rating_short: string;
	membership: string;
	flag_homecontroller: boolean;
	flag_broadcastOptedIn: string | number | boolean | null;
};

/**
 * Pulls the facility roster from VATUSA and upserts it into `members`. Anyone no longer on the
 * roster is marked inactive (not deleted), and `unsubscribed_at` is never touched.
 */
export async function syncRoster(env: Cloudflare.Env): Promise<RosterSyncResult> {
	const url = `${VATUSA_API_BASE_URL}/facility/${env.FACILITY_ID}/roster/both?apikey=${env.VATUSA_API_KEY}`;
	const response = await fetch(url);
	if (!response.ok) {
		throw new Error(`VATUSA roster request failed: ${response.status} ${response.statusText}`);
	}

	const { data } = (await response.json()) as { data?: VatusaRosterMember[] };

	// A failed or empty response must not deactivate the whole roster
	if (!Array.isArray(data) || data.length === 0) {
		throw new Error('VATUSA returned an empty roster; skipping sync');
	}

	const now = Date.now();
	const upsert = env.DB.prepare(
		`INSERT INTO members (cid, first_name, last_name, email, rating, membership, broadcast_opted_in, active, updated_at)
		VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?)
		ON CONFLICT (cid) DO UPDATE SET
			first_name = excluded.first_name,
			last_name = excluded.last_name,
			email = excluded.email,
			rating = excluded.rating,
			membership = excluded.membership,
			broadcast_opted_in = excluded.broadcast_opted_in,
			active = 1,
			updated_at = excluded.updated_at`
	);

	const statements = data.map((member) =>
		upsert.bind(
			String(member.cid),
			member.fname,
			member.lname,
			member.email?.trim().toLowerCase() || null,
			member.rating_short,
			member.membership === 'visit' || !member.flag_homecontroller ? 'visit' : 'home',
			isFlagSet(member.flag_broadcastOptedIn) ? 1 : 0,
			now
		)
	);

	const results = await env.DB.batch([
		...statements,
		env.DB.prepare('UPDATE members SET active = 0 WHERE active = 1 AND updated_at < ?').bind(now),
		env.DB.prepare(
			'INSERT INTO sync_state (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value'
		).bind(LAST_SYNC_KEY, String(now))
	]);

	const withEmail = data.filter((member) => member.email).length;
	if (withEmail === 0) {
		console.warn('VATUSA roster returned no emails; check the VATUSA_API_KEY permissions');
	}

	const result = {
		members: data.length,
		withEmail,
		deactivated: results.at(-2)?.meta.changes ?? 0
	};
	console.log('Roster sync complete', result);
	return result;
}

/**
 * The hourly cron. Nobody watches it, so staff are alerted when the sync starts failing or VATUSA
 * stops returning emails. Each alert goes out once when the problem starts, not every hour it lasts.
 */
export async function scheduledRosterSync(env: Cloudflare.Env): Promise<void> {
	let result: RosterSyncResult;
	try {
		result = await syncRoster(env);
	} catch (error) {
		await alertOnce(env, SYNC_FAILING_KEY, true, 'Roster sync failing', [
			`The hourly VATUSA roster sync failed: ${String(error)}`,
			'Broadcasts use the last roster that synced until it works again.'
		]);
		throw error;
	}

	await alertOnce(env, SYNC_FAILING_KEY, false);
	await alertOnce(env, NO_EMAILS_KEY, result.withEmail === 0, 'Roster has no email addresses', [
		`VATUSA returned ${result.members} roster members but no email addresses, so broadcasts would reach nobody.`,
		'Check that VATUSA_API_KEY is valid and can read the facility roster.'
	]);
}

const SYNC_FAILING_KEY = 'alert:roster_sync_failing';
const NO_EMAILS_KEY = 'alert:roster_no_emails';

/** Alert when `active` turns true; remember it so the next run stays quiet until it clears. */
async function alertOnce(
	env: Cloudflare.Env,
	key: string,
	active: boolean,
	title = '',
	lines: string[] = []
) {
	const raised = await env.DB.prepare('SELECT value FROM sync_state WHERE key = ?')
		.bind(key)
		.first<{ value: string }>();

	if (!active) {
		if (raised) await env.DB.prepare('DELETE FROM sync_state WHERE key = ?').bind(key).run();
		return;
	}
	if (raised) return;

	await env.DB.prepare('INSERT INTO sync_state (key, value) VALUES (?, ?)')
		.bind(key, String(Date.now()))
		.run();
	await alertStaff(env, title, lines);
}

function isFlagSet(flag: VatusaRosterMember['flag_broadcastOptedIn']) {
	return flag === true || flag === 1 || flag === '1' || flag === 'true';
}
