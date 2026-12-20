// node eval/check_split.mjs — splitObjects must recover glued calls and refuse junk.
import assert from "node:assert";
const src = (await import("node:fs")).readFileSync(new URL("../src/agent.js", import.meta.url), "utf8");
const body = src.slice(src.indexOf("export function splitObjects"), src.indexOf("// Make every tool call"));
const splitObjects = new Function(body.replace("export ", "") + "; return splitObjects;")();
assert.deepStrictEqual(splitObjects('{"query": "경복궁"}{"query": "창덕궁"}'), [{ query: "경복궁" }, { query: "창덕궁" }]);
assert.deepStrictEqual(splitObjects('{"q": "a}{b"} {"q": "\\"x"}'), [{ q: "a}{b" }, { q: '"x' }]);
assert.strictEqual(splitObjects('{"q": 1'), null);
assert.strictEqual(splitObjects('oops {"q":1}'), null);
console.log("split ok");
