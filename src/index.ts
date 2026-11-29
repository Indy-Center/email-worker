// src/index.ts
import { WorkerEntrypoint } from 'cloudflare:workers';
import { buildApp } from './app';
import { consumeEmailJobs, createBroadcast, getBroadcastStatus, type EmailJob } from './broadcasts';
import { scheduledRosterSync, syncRoster } from './roster';
import type { EmailRpc } from './client/api';
import type { BroadcastRequest } from './client/types';

const app = buildApp(); // Hono: /healthz, /unsubscribe

export default class Email extends WorkerEntrypoint<Cloudflare.Env> implements EmailRpc {
	fetch(request: Request) {
		return app.fetch(request, this.env, this.ctx);
	}

	scheduled() {
		return scheduledRosterSync(this.env);
	}

	queue(batch: MessageBatch<EmailJob>) {
		return consumeEmailJobs(batch, this.env);
	}

	broadcast(request: BroadcastRequest) {
		return createBroadcast(this.env, request);
	}

	getBroadcast(broadcastId: string) {
		return getBroadcastStatus(this.env, broadcastId);
	}

	syncRoster() {
		return syncRoster(this.env);
	}
}
