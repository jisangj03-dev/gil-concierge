import * as Sentry from "@sentry/cloudflare";
import { runAgent, VERSIONS } from "./agent.js";

// Hard daily cap so the public demo can never leave the Workers AI free allocation (10k neurons/day).
const DAILY_NEURON_CAP = 7000;

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8" } });

async function chat(req, env) {
  let body;
  try { body = await req.json(); } catch { return json({ error: "bad json" }, 400); }
  const { messages, conversationId, version = "v1" } = body || {};
  if (!Array.isArray(messages) || !messages.length || messages.length > 20) return json({ error: "messages: 1-20 items" }, 400);
  for (const m of messages) {
    if (!["user", "assistant"].includes(m?.role) || typeof m.content !== "string" || m.content.length > 1500)
      return json({ error: "each message: role user|assistant, content <= 1500 chars" }, 400);
  }
  if (!VERSIONS[version]) return json({ error: `version: ${Object.keys(VERSIONS).join("|")}` }, 400);

  const day = new Date().toISOString().slice(0, 10);
  const key = `neurons:${day}`;
  const used = Number(await env.BUDGET.get(key)) || 0;
  if (used > DAILY_NEURON_CAP) return json({ error: "Gil is resting: today's free model budget is used up. Try again tomorrow (UTC)." }, 429);

  if (typeof conversationId === "string" && /^[\w-]{8,64}$/.test(conversationId)) Sentry.setConversationId(conversationId);
  Sentry.setTag("gil.version", version);

  const t0 = Date.now();
  const out = await runAgent(env, { messages, version });
  await env.BUDGET.put(key, String(Math.round(used + out.neurons)), { expirationTtl: 3 * 86400 });
  return json({ ...out, ms: Date.now() - t0, budgetUsedToday: Math.round(used + out.neurons) });
}

export default Sentry.withSentry(
  (env) => ({
    dsn: env.SENTRY_DSN,
    environment: env.SENTRY_ENVIRONMENT,
    tracesSampleRate: 1.0,
    sendDefaultPii: false,
  }),
  {
    async fetch(req, env) {
      const url = new URL(req.url);
      if (url.pathname === "/api/chat" && req.method === "POST") return chat(req, env);
      if (url.pathname === "/api/health") return json({ ok: true, versions: Object.keys(VERSIONS) });
      return env.ASSETS.fetch(req);
    },
  }
);
