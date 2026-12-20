# Gil, a travel concierge for Korea, traced with Sentry

A Cloudflare Worker agent (Gemma 4 26B on Workers AI, four live tools) built for the
[Sentry Agent Tracing Challenge](https://dev.to/challenges/sentry-2026-12-02).

- Demo: https://gil-concierge.musunsai.workers.dev
- `src/agent.js`: the agent loop, v1 and v2, and every Sentry span and attribute
- `src/tools.js`: weather, exchange rate, public holidays, Wikipedia summary (v1 and v2)
- `eval/ask.py`: replays `eval/questions.json` against the live Worker, one JSON line per turn
  (`python eval/ask.py --set eval/questions.json v2 out.jsonl`)
- `eval/repeat.py`: asks the palace question N times in English and Korean
- `eval/results/`: the JSON lines from every run in the DEV post (three 26-turn runs per version, ten palace repeats per language)
- `scripts/patch-sentry.mjs`: records Workers AI reasoning on `gen_ai.chat` spans until
  [getsentry/sentry-javascript#27675](https://github.com/getsentry/sentry-javascript/issues/27675) is fixed.
  Run it after `npm install`.
- `docs/img`: the Sentry screenshots used in the post

Deploy: `npm install && node scripts/patch-sentry.mjs && npx wrangler secret put SENTRY_DSN && npx wrangler deploy`
(create your own KV namespace for `BUDGET` first).
