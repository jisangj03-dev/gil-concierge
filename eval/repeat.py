"""Ask one question N times per language and record each outcome. Usage:
  python -X utf8 eval/repeat.py palaces v1 10 out.jsonl
"""
import json, sys, time, urllib.error
from ask import call
import uuid

qid, version, n, out = sys.argv[1], sys.argv[2], int(sys.argv[3]), sys.argv[4]
items = [i for i in json.load(open("eval/questions.json", encoding="utf8")) if i["id"] == qid]
with open(out, "a", encoding="utf8") as f:
    for k in range(n):
        for item in items:
            conv = f"rep-{version}-{qid}-{item['lang']}-{uuid.uuid4().hex[:6]}"
            row = {"id": qid, "lang": item["lang"], "version": version, "conv": conv, "k": k}
            try:
                row.update(call([{"role": "user", "content": item["turns"][0]}], version, conv))
            except urllib.error.HTTPError as e:
                row["http"] = e.code
                row["error"] = e.read().decode("utf8", "replace")[:300]
            f.write(json.dumps(row, ensure_ascii=False) + "\n"); f.flush()
            print(k, item["lang"], row.get("http", 200), (row.get("reply") or row.get("error", ""))[:60], flush=True)
            time.sleep(2)
