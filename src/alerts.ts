import type { LarryBinding } from '@indy-center/indy-larry-worker';

/**
 * Staff alerts, posted as Larry (the `indy-larry` Worker) to ALERT_CHANNEL, one of Larry's
 * SEND_CHANNELS names. Only for things someone has to act on: emails that couldn't be sent and a
 * roster that couldn't be refreshed. With ALERT_CHANNEL empty, nothing is sent.
 *
 * Alerting never throws: a broken alert must not fail the send or the sync it's reporting on.
 */

const MAX_DESCRIPTION = 4000;
const RED = 0xed4245;

export type AlertEnv = { ALERT_CHANNEL?: string; LARRY?: unknown };

export async function alertStaff(env: AlertEnv, title: string, lines: string[]): Promise<void> {
	const channel = env.ALERT_CHANNEL?.trim();
	if (!channel || lines.length === 0) return;

	try {
		const larry = env.LARRY as LarryBinding;
		await larry.enqueue({
			channel,
			embeds: [
				{
					title: `📧 ${title}`,
					description: lines.join('\n').slice(0, MAX_DESCRIPTION),
					color: RED,
					timestamp: new Date().toISOString()
				}
			],
			// Error text can contain @everyone; an alert never pings anyone
			allowedMentions: { parse: [] }
		});
	} catch (error) {
		console.warn(`could not alert staff (${title}): ${String(error)}`);
	}
}
