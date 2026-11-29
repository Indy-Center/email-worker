import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { scheduledRosterSync, syncRoster } from '../src/roster';
import { envWithLarry, makeMember, mockUpstreams } from './helpers/fixtures';

afterEach(() => {
	vi.restoreAllMocks();
});

async function member(cid: string) {
	return env.DB.prepare('SELECT * FROM members WHERE cid = ?').bind(cid).first<{
		email: string | null;
		membership: string;
		broadcast_opted_in: number;
		active: number;
		unsubscribed_at: number | null;
	}>();
}

describe('syncRoster', () => {
	it('requests the facility roster with the API key', async () => {
		const upstream = mockUpstreams({ members: [makeMember({ cid: 1 })] });
		await syncRoster(env);

		expect(upstream.vatusaCalls).toEqual([
			'https://api.vatusa.net/facility/ZID/roster/both?apikey=test-vatusa-key'
		]);
	});

	it('stores members, normalising email, membership and the opt-in flag', async () => {
		mockUpstreams({
			members: [
				makeMember({ cid: 1, email: '  ADA@Example.com ', flag_broadcastOptedIn: '1' }),
				makeMember({
					cid: 2,
					membership: 'visit',
					flag_homecontroller: false,
					flag_broadcastOptedIn: null
				}),
				makeMember({ cid: 3, email: null, flag_broadcastOptedIn: true })
			]
		});

		expect(await syncRoster(env)).toEqual({ members: 3, withEmail: 2, deactivated: 0 });
		expect(await member('1')).toMatchObject({
			email: 'ada@example.com',
			membership: 'home',
			broadcast_opted_in: 1
		});
		expect(await member('2')).toMatchObject({ membership: 'visit', broadcast_opted_in: 0 });
		expect(await member('3')).toMatchObject({ email: null, broadcast_opted_in: 1 });
	});

	it('marks members who left the roster inactive without deleting them', async () => {
		const roster = { members: [makeMember({ cid: 1 }), makeMember({ cid: 2 })] };
		mockUpstreams(roster);
		await syncRoster(env);

		roster.members = [makeMember({ cid: 2 })];
		expect((await syncRoster(env)).deactivated).toBe(1);
		expect(await member('1')).toMatchObject({ active: 0 });
		expect(await member('2')).toMatchObject({ active: 1 });
	});

	it('reactivates a member who comes back', async () => {
		const roster = { members: [makeMember({ cid: 1 })] };
		mockUpstreams(roster);
		await env.DB.prepare(
			`INSERT INTO members (cid, first_name, last_name, rating, membership, active, updated_at)
			VALUES ('1', 'a', 'b', 'S1', 'home', 0, 0)`
		).run();

		await syncRoster(env);
		expect(await member('1')).toMatchObject({ active: 1 });
	});

	it('never clears an unsubscribe', async () => {
		mockUpstreams({ members: [makeMember({ cid: 1 })] });
		await syncRoster(env);
		await env.DB.prepare("UPDATE members SET unsubscribed_at = 123 WHERE cid = '1'").run();

		await syncRoster(env);
		expect(await member('1')).toMatchObject({ unsubscribed_at: 123 });
	});

	it('refuses an empty roster so a VATUSA glitch cannot deactivate everyone', async () => {
		const roster = { members: [makeMember({ cid: 1 })] };
		mockUpstreams(roster);
		await syncRoster(env);

		roster.members = [];
		await expect(syncRoster(env)).rejects.toThrow(/empty roster/);
		expect(await member('1')).toMatchObject({ active: 1 });
	});

	it('throws when VATUSA returns an error', async () => {
		mockUpstreams({ members: [], response: new Response('down', { status: 503 }) });
		await expect(syncRoster(env)).rejects.toThrow(/VATUSA roster request failed: 503/);
	});
});

describe('scheduledRosterSync', () => {
	it('alerts staff once when the sync starts failing, and rethrows', async () => {
		const roster: Parameters<typeof mockUpstreams>[0] = {
			members: [],
			response: new Response('down', { status: 503 })
		};
		mockUpstreams(roster);
		const { env: e, alerts } = envWithLarry(env);

		await expect(scheduledRosterSync(e)).rejects.toThrow(/503/);
		await expect(scheduledRosterSync(e)).rejects.toThrow(/503/);

		expect(alerts).toHaveLength(1);
		expect(alerts[0]!.embeds![0]!.title).toBe('📧 Roster sync failing');
	});

	it('alerts again for a new failure after a sync succeeds', async () => {
		const roster: Parameters<typeof mockUpstreams>[0] = {
			members: [makeMember({ cid: 1 })],
			response: new Response('down', { status: 503 })
		};
		mockUpstreams(roster);
		const { env: e, alerts } = envWithLarry(env);

		await expect(scheduledRosterSync(e)).rejects.toThrow();
		roster.response = undefined;
		await scheduledRosterSync(e);
		roster.response = new Response('down', { status: 503 });
		await expect(scheduledRosterSync(e)).rejects.toThrow();

		expect(alerts.map((alert) => alert.embeds![0]!.title)).toEqual([
			'📧 Roster sync failing',
			'📧 Roster sync failing'
		]);
	});

	it('alerts once when VATUSA stops returning emails', async () => {
		mockUpstreams({ members: [makeMember({ cid: 1, email: null })] });
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		const { env: e, alerts } = envWithLarry(env);

		await scheduledRosterSync(e);
		await scheduledRosterSync(e);

		expect(alerts).toHaveLength(1);
		expect(alerts[0]!.embeds![0]!.title).toBe('📧 Roster has no email addresses');
	});

	it('stays quiet when the sync is healthy', async () => {
		mockUpstreams({ members: [makeMember({ cid: 1 })] });
		const { env: e, alerts } = envWithLarry(env);

		await scheduledRosterSync(e);
		expect(alerts).toHaveLength(0);
	});
});
