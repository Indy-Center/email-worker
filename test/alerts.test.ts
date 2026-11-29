import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { alertStaff } from '../src/alerts';
import { envWithLarry } from './helpers/fixtures';

afterEach(() => {
	vi.restoreAllMocks();
});

describe('alertStaff', () => {
	it('queues one embed to ALERT_CHANNEL through Larry, pinging nobody', async () => {
		const { env: e, alerts } = envWithLarry(env, 'tech-alerts');
		await alertStaff(e, 'Broadcast emails failed', ['first @everyone', 'second']);

		expect(alerts).toHaveLength(1);
		expect(alerts[0]).toMatchObject({
			channel: 'tech-alerts',
			allowedMentions: { parse: [] },
			embeds: [{ title: '📧 Broadcast emails failed', description: 'first @everyone\nsecond' }]
		});
	});

	it('sends nothing when ALERT_CHANNEL is empty', async () => {
		const { env: e, alerts } = envWithLarry(env, '  ');
		await alertStaff(e, 'title', ['line']);
		expect(alerts).toHaveLength(0);
	});

	it('sends nothing when there is nothing to report', async () => {
		const { env: e, alerts } = envWithLarry(env);
		await alertStaff(e, 'title', []);
		expect(alerts).toHaveLength(0);
	});

	it('keeps the description under Discord’s embed limit', async () => {
		const { env: e, alerts } = envWithLarry(env);
		await alertStaff(e, 'title', ['x'.repeat(5000)]);
		expect(alerts[0]!.embeds![0]!.description).toHaveLength(4000);
	});

	it('never throws when Larry fails', async () => {
		const failing = {
			...env,
			ALERT_CHANNEL: 'tech-alerts',
			LARRY: {
				async enqueue() {
					throw new Error('Unknown channel "tech-alerts"');
				}
			}
		};
		const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

		await expect(alertStaff(failing, 'title', ['line'])).resolves.toBeUndefined();
		expect(warn).toHaveBeenCalledWith(expect.stringContaining('Unknown channel'));
	});
});
