"""Call Gil once or run an eval set. Usage:
  python -X utf8 eval/ask.py "question" [version]
  python -X utf8 eval/ask.py --set eval/questions.json v1 out.jsonl
"""
import json, sys, time, uuid, urllib.request

BASE = "https://gil-concierge.musunsai.workers.dev"


def call(messages, version="v1", conv=None):
    body = {"messages": messages, "version": version, "conversationId": conv or f"eval-{uuid.uuid4().hex[:12]}"}
    req = urllib.request.Request(
        BASE + "/api/chat",
        data=json.dumps(body).encode(),
        headers={"content-type": "application/json", "user-agent": "gil-eval/1.0"},
    )
    with urllib.request.urlopen(req, timeout=180) as r:
        return json.load(r)


def show(q, d):
    s = d["stats"]
    print(f"Q: {q}\nA: {d['reply'][:400]!r}")
    print(f"   in={s['input']} out={s['output']} steps={s['steps']} tools={s['toolCalls']} err={s['toolErrors']} neurons={d['neurons']:.1f} ms={d['ms']}")
    for t in s["tools"]:
        print(f"   - {t['name']} {json.dumps(t['args'], ensure_ascii=False)} {'ok ' + str(t.get('chars')) if t['ok'] else 'ERR ' + t['error']}")


if __name__ == "__main__":
    if sys.argv[1] == "--set":
        qs = json.load(open(sys.argv[2], encoding="utf8"))
        version, out = sys.argv[3], sys.argv[4]
        with open(out, "a", encoding="utf8") as f:
            for item in qs:
                conv = f"eval-{version}-{item['id']}-{uuid.uuid4().hex[:6]}"
                msgs = []
                for turn in item["turns"]:
                    msgs.append({"role": "user", "content": turn})
                    try:
                        d = call(msgs, version, conv)
                    except Exception as e:
                        print("FAIL", item["id"], e); d = None
                    if not d: break
                    show(turn, d)
                    f.write(json.dumps({"id": item["id"], "lang": item["lang"], "version": version, "conv": conv, "q": turn, **d}, ensure_ascii=False) + "\n")
                    msgs.append({"role": "assistant", "content": d["reply"]})
                    time.sleep(2)
    else:
        q = sys.argv[1]
        show(q, call([{"role": "user", "content": q}], sys.argv[2] if len(sys.argv) > 2 else "v1"))
