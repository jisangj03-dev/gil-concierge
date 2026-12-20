// Replays two real Workers AI responses from @cf/google/gemma-4-26b-a4b-it (saved in ../raw_1220/)
// through @sentry/server-utils' Workers AI instrumentation and prints what lands on the span.
import { readFileSync } from "node:fs";
import { Client, createTransport, resolvedSyncPromise, setCurrentClient, spanToStaticSpanJSON } from "@sentry/core";
import { instrumentWorkersAiClient } from "@sentry/server-utils";

const raw = new URL("../../raw_1220/", import.meta.url);
const nonStream = JSON.parse(readFileSync(new URL("nonstream_gemma.json", raw), "utf8"));
const streamText = readFileSync(new URL("stream_gemma.txt", raw), "utf8");

class C extends Client {
  eventFromException() { return resolvedSyncPromise({}); }
  eventFromMessage() { return resolvedSyncPromise({}); }
}
const client = new C({
  dsn: "https://public@dsn.ingest.sentry.io/1337", tracesSampleRate: 1, traceLifecycle: "static",
  integrations: [], stackParser: () => [],
  transport: () => createTransport({ recordDroppedEvent() {} }, () => resolvedSyncPromise({})),
});
setCurrentClient(client); client.init();
const spans = []; client.on("spanEnd", s => spans.push(s));

const fake = { run: async (_m, inputs) => inputs.stream
  ? new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode(streamText)); c.close(); } })
  : nonStream };

const ai = instrumentWorkersAiClient(fake);
const messages = [{ role: "user", content: "Weather in Busan tomorrow? Use the tool." }];
await ai.run("@cf/google/gemma-4-26b-a4b-it", { messages });
const rd = (await ai.run("@cf/google/gemma-4-26b-a4b-it", { messages, stream: true })).getReader();
while (!(await rd.read()).done);

const reasoningNS = nonStream.choices[0].message.reasoning;
for (const [i, s] of spans.entries()) {
  const d = spanToStaticSpanJSON(s).data;
  console.log(i ? "--- stream: true" : "--- no stream");
  console.log("gen_ai.output.messages =", d["gen_ai.output.messages"]);
  console.log("gen_ai.usage.output_tokens =", d["gen_ai.usage.output_tokens"]);
  console.log("reasoning anywhere on span:", JSON.stringify(d).includes("The user is asking for the weather in Busan"));
}
console.log("non-stream reasoning chars:", reasoningNS.length);
