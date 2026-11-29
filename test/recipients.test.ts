import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { fetchRecipients } from '../src/recipients';
import { envWithCommunity, makeRecipient } from './helpers/fixtures';

describe('fetchRecipients', () => {
	it("returns community-website's answer", async () => {
		const { env: e, calls } = envWithCommunity(env, {
			recipients: [makeRecipient({ cid: '1' })],
			withoutEmail: 2
		});

		expect(await fetchRecipients(e)).toEqual({
			recipients: [makeRecipient({ cid: '1' })],
			rosterSize: 3,
			withoutEmail: 2
		});
		expect(calls).toHaveLength(1);
	});

	it('throws when community-website has nobody with an email', async () => {
		const { env: e } = envWithCommunity(env, { recipients: [], withoutEmail: 5 });

		await expect(fetchRecipients(e)).rejects.toThrow(
			'community-website returned no recipients (roster of 5, 5 without an email)'
		);
	});

	it("passes on community-website's error", async () => {
		const { env: e } = envWithCommunity(env, { recipients: [], error: new Error('D1 is down') });

		await expect(fetchRecipients(e)).rejects.toThrow('D1 is down');
	});

	it('reaches the CommunityRpc entrypoint over the real binding', async () => {
		const result = await fetchRecipients(env);
		expect(result.recipients.map((r) => r.cid)).toEqual(['1', '2']);
		expect(result.withoutEmail).toBe(1);
	});
});
