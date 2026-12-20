import * as Sentry from "@sentry/cloudflare";
import { toolDefs, toolsV1, toolsV2, ToolError } from "./tools.js";

export const MODEL = "@cf/google/gemma-4-26b-a4b-it";
// Workers AI list price for this model: $0.10 / M input, $0.30 / M output.
// 1,000 neurons = $0.011, so: neurons = in*0.00909 + out*0.02727
const USD_IN = 0.1 / 1e6, USD_OUT = 0.3 / 1e6;
export const neurons = (i, o) => (i * USD_IN + o * USD_OUT) / 0.011 * 1000;

const MAX_STEPS = 6;

export const VERSIONS = {
  v1: {
    agent: "gil-v1",
    system:
      "You are Gil, a friendly travel concierge for people visiting Korea. " +
      "Use the tools to get live weather, exchange rates, public holidays and place facts. " +
      "Answer in the same language the user writes in. Be concise.",
    tools: toolsV1,
  },
  v2: {
    agent: "gil-v2",
    system:
      "You are Gil, a friendly travel concierge for people visiting Korea. " +
      "Use the tools to get live weather, exchange rates, public holidays and place facts. " +
      "Call one tool per tool call; to look up two things, make two calls. " +
      "Answer in the same language the user writes in, in under 120 words.",
    tools: toolsV2,
    repair: true,
    dated: true, // Both versions asked for 2025 holidays in December 2026: without a date the model guesses "next week".
  },
};

// Gemma sometimes glues parallel calls into one arguments string: {"query":"A"}{"query":"B"}.
// Split it back into separate JSON objects. Returns null if it isn't a run of objects.
export function splitObjects(s) {
  const out = [];
  let depth = 0, start = -1, inStr = false, esc = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inStr) { if (esc) esc = false; else if (c === "\\") esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === "{") { if (depth++ === 0) start = i; }
    else if (c === "}") { if (--depth === 0) { try { out.push(JSON.parse(s.slice(start, i + 1))); } catch { return null; } } }
    else if (depth === 0 && !/\s/.test(c)) return null;
  }
  return depth === 0 && out.length ? out : null;
}

// Make every tool call's arguments valid JSON before it goes back into the history.
function repairToolCalls(calls, stats) {
  const fixed = [];
  let split = 0, dropped = 0;
  for (const tc of calls) {
    const a = tc.function?.arguments;
    if (typeof a !== "string") { fixed.push({ ...tc, function: { ...tc.function, arguments: JSON.stringify(a ?? {}) } }); continue; }
    try { JSON.parse(a); fixed.push(tc); continue; } catch {}
    const parts = splitObjects(a);
    if (!parts) { dropped++; continue; }
    split++;
    parts.forEach((p, k) =>
      fixed.push({ ...tc, id: `${tc.id}_${k}`, function: { ...tc.function, arguments: JSON.stringify(p) } }));
  }
  stats.split += split; stats.dropped += dropped;
  return fixed;
}

const toOpenAITools = (defs) => defs.map((d) => ({ type: "function", function: d }));

// OpenAI-style messages -> Sentry {role, parts}
function toParts(m) {
  if (m.role === "tool")
    return { role: "tool", parts: [{ type: "tool_call_response", id: m.tool_call_id, result: m.content }] };
  const parts = [];
  if (m.content) parts.push({ type: "text", content: m.content });
  for (const tc of m.tool_calls || [])
    parts.push({ type: "tool_call", id: tc.id, name: tc.function.name, arguments: safeParse(tc.function.arguments) });
  return { role: m.role, parts };
}

function safeParse(s) {
  try { return typeof s === "string" ? JSON.parse(s) : s; } catch { return s; }
}

export async function runAgent(env, { messages, version = "v1" }) {
  const cfg = VERSIONS[version] || VERSIONS.v1;
  const convo = messages.map((m) => ({ role: m.role, content: m.content }));
  const stats = { input: 0, output: 0, steps: 0, toolCalls: 0, toolErrors: 0, tools: [], reasoningChars: 0, split: 0, dropped: 0 };

  return Sentry.startSpan(
    {
      op: "gen_ai.invoke_agent",
      name: `invoke_agent ${cfg.agent}`,
      attributes: {
        "gen_ai.operation.name": "invoke_agent",
        "gen_ai.agent.name": cfg.agent,
        "gen_ai.provider.name": "cloudflare-workers-ai",
        "gen_ai.request.model": MODEL,
        "gen_ai.input.messages": JSON.stringify(convo.map(toParts)),
        "gil.version": version,
      },
    },
    async (agentSpan) => {
      let reply = "";
      for (let step = 0; step < MAX_STEPS; step++) {
        stats.steps++;
        const msg = await chat(env, cfg, convo, stats);
        convo.push(msg);
        if (msg.failed) { convo.pop(); break; }
        if (!msg.tool_calls?.length) { reply = msg.content || ""; break; }
        for (const tc of msg.tool_calls) {
          const result = await runTool(cfg, tc, stats);
          convo.push({ role: "tool", tool_call_id: tc.id, content: result });
        }
      }
      if (!reply) reply = "Sorry, I couldn't finish that one.";
      agentSpan.setAttributes({
        "gen_ai.output.messages": JSON.stringify([{ role: "assistant", parts: [{ type: "text", content: reply }] }]),
        "gen_ai.usage.input_tokens": stats.input,
        "gen_ai.usage.output_tokens": stats.output,
        "gil.steps": stats.steps,
        "gil.tool_calls": stats.toolCalls,
        "gil.tool_errors": stats.toolErrors,
        "gil.reasoning_chars": stats.reasoningChars,
        "gil.tool_calls_split": stats.split,
        "gil.tool_calls_dropped": stats.dropped,
        "gil.retries_no_thinking": stats.retries || 0,
      });
      return { reply, stats, neurons: neurons(stats.input, stats.output) };
    }
  );
}

// No span here on purpose. @sentry/cloudflare already wraps env.AI.run in a gen_ai.chat span
// (model, messages, tool calls, tokens). A hand-made chat span on top of it counted every model
// call twice on the AI Agents dashboard (4 LLM calls and 14,492 tokens for a run that made 2 calls
// and used 7,246), so the SDK's span is the only chat span now. Its one gap, reasoning output,
// is filled by scripts/patch-sentry.mjs (the fix proposed in getsentry/sentry-javascript#27675).
async function chat(env, cfg, convo, stats) {
  const req = {
    messages: [{ role: "system", content: cfg.dated ? `${cfg.system} Today is ${new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Seoul" })} in Korea.` : cfg.system }, ...convo],
    tools: toOpenAITools(toolDefs),
    max_tokens: 800,
  };
  // v2: think when choosing tools, not when writing up tool results.
  const think = !cfg.noThink && !(cfg.repair && convo.at(-1)?.role === "tool");
  if (cfg.repair) req.chat_template_kwargs = { enable_thinking: think };
  let res;
  try {
    res = await env.AI.run(MODEL, req);
  } catch (e) {
    if (!cfg.repair) throw e; // v1: the request dies with a 500
    Sentry.captureException(e);
    return { role: "assistant", content: "", failed: true };
  }
  const m = res.choices?.[0]?.message || {};
  const u = res.usage || {};
  stats.input += u.prompt_tokens || 0; stats.output += u.completion_tokens || 0;
  stats.reasoningChars += (m.reasoning_content || m.reasoning || "").length;
  // v2: if thinking used the whole budget and left nothing (finish_reason "length", no text, no
  // tool call), ask once more with thinking off instead of returning an empty answer.
  if (cfg.repair && think && res.choices?.[0]?.finish_reason === "length" && !m.content && !m.tool_calls?.length) {
    stats.retries = (stats.retries || 0) + 1;
    return chat(env, { ...cfg, noThink: true }, convo, stats);
  }
  const msg = { role: "assistant", content: m.content || "" };
  if (m.tool_calls?.length) {
    console.log("raw_tool_calls", JSON.stringify(m.tool_calls));
    msg.tool_calls = cfg.repair ? repairToolCalls(m.tool_calls, stats) : m.tool_calls;
  }
  return msg;
}

async function runTool(cfg, tc, stats) {
  const name = tc.function?.name;
  const args = safeParse(tc.function?.arguments) || {};
  const def = toolDefs.find((d) => d.name === name);
  stats.toolCalls++;
  return Sentry.startSpan(
    {
      op: "gen_ai.execute_tool",
      name: `execute_tool ${name}`,
      attributes: {
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.agent.name": cfg.agent,
        "gen_ai.tool.name": name,
        "gen_ai.tool.description": def?.description || "",
        "gen_ai.tool.call.arguments": JSON.stringify(args),
      },
    },
    async (span) => {
      try {
        const fn = cfg.tools[name];
        if (!fn) throw new ToolError(`Unknown tool ${name}`, "unknown_tool");
        const out = JSON.stringify(await fn(args));
        span.setAttribute("gen_ai.tool.call.result", out);
        span.setAttribute("gil.result_chars", out.length);
        stats.tools.push({ name, args, ok: true, chars: out.length });
        return out;
      } catch (e) {
        stats.toolErrors++;
        span.setStatus({ code: 2, message: "internal_error" });
        span.setAttribute("error.type", e.code || e.name || "Error");
        const out = JSON.stringify({ error: e.message });
        span.setAttribute("gen_ai.tool.call.result", out);
        stats.tools.push({ name, args, ok: false, error: e.message });
        return out;
      }
    }
  );
}
