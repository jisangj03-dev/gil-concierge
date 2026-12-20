// Applies the non-streaming part of getsentry/sentry-javascript#27675's fix
// (fork jisangj03-dev/sentry-javascript@e0069de) to the installed @sentry/server-utils build,
// so the SDK's own gen_ai.chat span records Workers AI reasoning output.
// ponytail: string patch on a built file; delete once the upstream fix ships in a release.
import { readFileSync, writeFileSync, readdirSync } from "node:fs";

const dir = new URL("../node_modules/@sentry/server-utils/build/esm/chunks/", import.meta.url);
const file = readdirSync(dir).find((f) => f.startsWith("shared-ai~") && f.endsWith(".no-diagnostic-channels.js"));
const path = new URL(file, dir);
let src = readFileSync(path, "utf8");

if (src.includes("reasoningText")) {
  console.log("already patched");
  process.exit(0);
}

const edits = [
  [
    "function buildOutputMessage({ responseText, toolCalls, finishReason }) {\n\tconst parts = [];\n",
    "function buildOutputMessage({ reasoningText, responseText, toolCalls, finishReason }) {\n\tconst parts = [];\n\tif (typeof reasoningText === \"string\" && reasoningText.length > 0) parts.push({\n\t\ttype: \"reasoning\",\n\t\tcontent: reasoningText\n\t});\n",
  ],
  [
    "\t\tresponseText: typeof message?.content === \"string\" ? message.content : void 0,\n",
    "\t\treasoningText: [message?.reasoning_content, message?.reasoning].find((v) => typeof v === \"string\" && v.length > 0),\n\t\tresponseText: typeof message?.content === \"string\" ? message.content : void 0,\n",
  ],
];
for (const [from, to] of edits) {
  if (src.split(from).length !== 2) throw new Error("patch anchor not found exactly once: " + from.slice(0, 60));
  src = src.replace(from, to);
}
writeFileSync(path, src);
console.log("patched", file);
