# email-worker

Cloudflare Worker that sends ARTCC-wide email broadcasts to the Indy Center roster. Other Workers call `broadcast()` over a service binding. Recipients are read from community-website at send time (roster members with the email on their site account), and emails go out through a queue with retries. Built on Hono + `WorkerEntrypoint`, with D1 holding only unsubscribes, broadcasts and a delivery log. No roster copy is kept.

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

const { broadcastId, recipientCount, withoutEmail } = await env.EMAIL.broadcast({
	subject: 'FNO this Friday',
	html: '<p>Hi {{firstName}},</p><p>…</p>', // {{firstName}} is filled in per recipient
	text: 'Hi {{firstName}}, …', // optional plain-text version
	audience: { ratings: ['S1', 'S2'] }, // optional; default is the whole roster
	requestedBy: user.cid
});
```

- `broadcast(request)`: reads the roster from community-website, then queues one email per matching member. Resolves once queued with `{ broadcastId, recipientCount, withoutEmail }`. Throws if the subject or body is empty, community-website can't be reached, or nobody matches.
- `getBroadcast(broadcastId)`: `{ sent, failed, pending, … }`, or `null`.

**Who gets emailed.** Everyone on community-website's controller roster copy (from training-tools) who has signed in to community-website, so has an email on their account, and hasn't unsubscribed. Roster members who have never signed in can't be emailed; `withoutEmail` counts them. VATUSA's broadcast opt-in flag isn't used: our unsubscribe link is the opt-out.

**Delivery.** Recipients are queued in jobs of 50; each job is one Resend batch call. Rate limits and provider errors retry with backoff (5 attempts, then `email-dlq`); rejected batches are recorded as failed. Every send is logged in `deliveries`, so a redelivered job never emails anyone twice, and the Resend `Idempotency-Key` covers a response lost after sending. Members who unsubscribe after a broadcast is queued are skipped.

## HTTP surface

- `GET /healthz` — liveness check.
- `GET /unsubscribe?cid=…&token=…` — confirmation page (a GET never unsubscribes, so mail-client link scanners can't).
- `POST /unsubscribe?cid=…&token=…` — unsubscribes; also serves RFC 8058 one-click unsubscribe from the `List-Unsubscribe` header. Tokens are HMAC-signed per CID.

## Bindings

| Binding       | Type    | Purpose                                                                    |
| ------------- | ------- | -------------------------------------------------------------------------- |
| `DB`          | D1      | `email_db`: unsubscribes, broadcasts, deliveries (by CID)                  |
| `EMAIL_QUEUE` | Queue   | `email-queue`: recipient jobs, consumed by this Worker                     |
| `COMMUNITY`   | Service | `community-website`, entrypoint `CommunityRpc`: `getBroadcastRecipients()` |
| `LARRY`       | Service | `indy-larry`: posts staff alerts to Discord                                |

Delete a row from `unsubscribes` to re-subscribe someone. community-website doesn't publish a types package, so the `CommunityRpc` contract is declared in `src/recipients.ts`; keep it in step with community-website's `src/lib/server/broadcastRecipients.ts`.

## Staff alerts

Alerts go to Discord as Larry (`LARRY.enqueue()`), in `ALERT_CHANNEL`: a channel name from Larry's `SEND_CHANNELS`, set in `wrangler.jsonc` to `tech-team-alerts`, the channel Larry's own alerts use. Empty sends none. They're only for things someone has to act on:

- **Emails the provider rejected** (a 4xx, like an unverified domain), and **emails on their last retry** before `email-dlq`. One alert per queue batch.

Alerts never ping anyone and never throw: if Larry is down or refuses the channel, the reason is logged and the send carries on. A broadcast that can't reach community-website isn't alerted: it fails back to the caller, who is there to see it.

## Project layout

- `src/index.ts` — `Email` `WorkerEntrypoint`: RPC methods, `fetch` → Hono, `queue` consumer.
- `src/app.ts` — Hono app (`/healthz`, `/unsubscribe`).
- `src/broadcasts.ts` — audience selection, queueing, the consumer and the delivery log.
- `src/recipients.ts` — reads the recipients from community-website (`COMMUNITY`).
- `src/alerts.ts` — staff alerts through Larry.
- `src/mailer.ts` — Resend client. The only provider-specific code; swap providers here.
- `src/unsubscribe.ts` — signed unsubscribe links and the unsubscribe page.
- `src/client/` — published RPC types (`@indy-center/email`).
- `src/migrations/` — D1 migrations.

## Local development

```bash
npm install
cp .dev.vars.example .dev.vars   # Resend key, unsubscribe secret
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
| `ENV_RESEND_API_KEY`         | `RESEND_API_KEY`                                                            |
| `ENV_UNSUBSCRIBE_SECRET`     | `UNSUBSCRIBE_SECRET`: signs unsubscribe links; changing it breaks sent ones |

Publishing uses npm trusted publishing, so the package needs this repository and `build-and-deploy.yml` added as a trusted publisher on npmjs.com before the first publish.

One-time setup before the first deploy:

```bash
npx wrangler d1 create email_db          # paste the id into wrangler.jsonc
npx wrangler queues create email-queue
npx wrangler queues create email-dlq
```

Alerts go to `tech-team-alerts`, which must stay in Larry's `SEND_CHANNELS` (indy-larry's `ENV_SEND_CHANNELS`); Larry's own alerts already need it there.

Resend also needs `flyindycenter.com` verified (it gives DNS records to add in Cloudflare). The roster is ~160 people, over Resend's free daily limit, so a paid plan is needed. Deploying creates the `email.flyindycenter.com` custom domain that unsubscribe links point to.

After changing `src/client/`, bump `version`; the deploy publishes it.

## Disclaimer

We are not affiliated with the FAA or any aviation governing body. This software is for flight simulation use on the [VATSIM](https://www.vatsim.net) network.
