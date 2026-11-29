import { Hono } from 'hono';
import { handleUnsubscribe } from './unsubscribe';

export function buildApp() {
	const app = new Hono<{ Bindings: Cloudflare.Env }>();
	app.get('/healthz', (c) => c.json({ ok: true }));
	app.on(['GET', 'POST'], '/unsubscribe', (c) => handleUnsubscribe(c.req.raw, c.env));
	return app;
}
