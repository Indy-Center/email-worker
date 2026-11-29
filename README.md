# email-worker

Cloudflare Worker that sends ARTCC-wide email broadcasts to the Indy Center roster. Other Workers call `broadcast()` over a service binding; the recipient list is the VATUSA facility roster, refreshed hourly, and emails go out through a queue with retries. Built on Hono + `WorkerEntrypoint`, with D1 holding the roster copy, unsubscribes and a delivery log.

[![Build and Deploy](https://github.com/Indy-Center/email-worker/actions/workflows/build-and-deploy.yml/badge.svg)](https://github.com/Indy-Center/email-worker/actions/workflows/build-and-deploy.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

## RPC surface

Published as `@indy-center/email` (built from `src/client/`). The binding targets the default export, the `Email` class:

```jsonc
// caller's wrangler.jsonc
"services": [{ "binding": "EMAIL", "service": "email" }]
```

```ts
import type { EmailBinding } from '@indy-center/email';

const { broadcastId, recipientCount } = await env.EMAIL.broadcast({
	subject: 'FNO this Friday',
	html: '<p>Hi {{firstName}},</p><p>…</p>', // {{firstName}} is filled in per recipient
	text: 'Hi {{firstName}}, …', // optional plain-text version
	audience: { membership: ['home'], ratings: ['S1', 'S2'] }, // optional; default is everyone opted in
	requestedBy: user.cid
});
```

- `broadcast(request)` — refreshes the roster, then queues one email per matching member. Resolves once queued with `{ broadcastId, recipientCount }`. Throws if the subject or body is empty, or nobody matches.
- `getBroadcast(broadcastId)` — `{ sent, failed, pending, … }`, or `null`.
- `syncRoster()` — refresh from VATUSA now instead of waiting for the cron.

**Who gets emailed.** Active roster members (home and visiting) with an email on VATUSA who haven't unsubscribed. By default only members with VATUSA's broadcast opt-in flag set; pass `audience.includeNotOptedIn: true` for mandatory facility notices.

**Delivery.** Recipients are queued in jobs of 50; each job is one Resend batch call. Rate limits and provider errors retry with backoff (5 attempts, then `email-dlq`); rejected batches are recorded as failed. Every send is logged in `deliveries`, so a redelivered job never emails anyone twice, and the Resend `Idempotency-Key` covers a response lost after sending. Members who unsubscribe after a broadcast is queued are skipped.

## HTTP surface

- `GET /healthz` — liveness check.
- `GET /unsubscribe?cid=…&token=…` — confirmation page (a GET never unsubscribes, so mail-client link scanners can't).
- `POST /unsubscribe?cid=…&token=…` — unsubscribes; also serves RFC 8058 one-click unsubscribe from the `List-Unsubscribe` header. Tokens are HMAC-signed per CID.

## Bindings

| Binding       | Type    | Purpose                                                       |
| ------------- | ------- | ------------------------------------------------------------- |
| `DB`          | D1      | `email_db`: roster copy, unsubscribes, broadcasts, deliveries |
| `EMAIL_QUEUE` | Queue   | `email-queue`: recipient jobs, consumed by this Worker        |
| `LARRY`       | Service | `indy-larry`: posts staff alerts to Discord                   |

Cron `0 * * * *` refreshes the roster from VATUSA. People who leave the roster are marked inactive, not deleted; an empty or failed VATUSA response never deactivates anyone. Unsubscribes (`members.unsubscribed_at`) are never touched by a sync; clear the column to re-subscribe someone.

## Staff alerts

Alerts go to Discord as Larry (`LARRY.enqueue()`), in `ALERT_CHANNEL`: a channel name from Larry's `SEND_CHANNELS`, set in `wrangler.jsonc`. Empty, the default, sends none. They're only for things someone has to act on:

- **Emails the provider rejected** (a 4xx, like an unverified domain), and **emails on their last retry** before `email-dlq`. One alert per queue batch.
- **The roster sync failing**, or **VATUSA returning no email addresses** (a bad or underpowered `VATUSA_API_KEY`). Each is alerted once when it starts and stays quiet until it clears, so an outage doesn't post every hour.

Alerts never ping anyone and never throw: if Larry is down or refuses the channel, the reason is logged and the send or sync carries on.

## Project layout

- `src/index.ts` — `Email` `WorkerEntrypoint`: RPC methods, `fetch` → Hono, `scheduled` roster sync, `queue` consumer.
- `src/app.ts` — Hono app (`/healthz`, `/unsubscribe`).
- `src/broadcasts.ts` — audience selection, queueing, the consumer and the delivery log.
- `src/roster.ts` — VATUSA roster sync and the cron that alerts when it fails.
- `src/alerts.ts` — staff alerts through Larry.
- `src/mailer.ts` — Resend client. The only provider-specific code; swap providers here.
- `src/unsubscribe.ts` — signed unsubscribe links and the unsubscribe page.
- `src/client/` — published RPC types (`@indy-center/email`).
- `src/migrations/` — D1 migrations.

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars   # VATUSA key, Resend key, unsubscribe secret
npm run cf-typegen
npm run db:migrate:local
npm run dev                      # http://localhost:8787
```

## Tests

```bash
npm test             # vitest in the Workers runtime (D1 + service binding), upstreams mocked
npm run typecheck    # tsc --noEmit
npm run format:check # prettier --check
```

## Deployment

Pushing to `main` runs `.github/workflows/build-and-deploy.yml`. It runs CI first (`ci.yml`, as a reusable workflow) and stops if any check fails. Then it applies D1 migrations, deploys, and sets the Worker's secrets. A separate job publishes `@indy-center/email` to npm when `package.json`'s `version` isn't on npm yet.

Repository secrets:

| Secret                       | Becomes                                                                     |
| ---------------------------- | --------------------------------------------------------------------------- |
| `CLOUDFLARE_WORKERS_API_KEY` | The deploy token: Workers Scripts:Edit, D1:Edit, Queues:Edit                |
| `ENV_VATUSA_API_KEY`         | `VATUSA_API_KEY`: roster emails are only returned with it                   |
| `ENV_RESEND_API_KEY`         | `RESEND_API_KEY`                                                            |
| `ENV_UNSUBSCRIBE_SECRET`     | `UNSUBSCRIBE_SECRET`: signs unsubscribe links; changing it breaks sent ones |

Publishing uses npm trusted publishing, so the package needs this repository and `build-and-deploy.yml` added as a trusted publisher on npmjs.com before the first publish.

The deploy creates the `email_db` D1 database and the `email-queue` and `email-dlq` queues if they don't exist yet, and swaps the real database id in for the placeholder in `wrangler.jsonc`, so there are no manual Cloudflare steps.

For alerts, add a channel to Larry's `SEND_CHANNELS` (in indy-larry's deploy) and put its name in `ALERT_CHANNEL`.

Resend also needs `flyindycenter.com` verified (it gives DNS records to add in Cloudflare). The roster is ~160 people, over Resend's free daily limit, so a paid plan is needed. Deploying creates the `email.flyindycenter.com` custom domain that unsubscribe links point to.

After changing `src/client/`, bump `version`; the deploy publishes it.

## Disclaimer

We are not affiliated with the FAA or any aviation governing body. This software is for flight simulation use on the [VATSIM](https://www.vatsim.net) network.
