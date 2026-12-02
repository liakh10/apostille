# Recipe: Anthropic Python SDK. The client reads ANTHROPIC_BASE_URL; the raw response carries the receipt id.
#   pip install anthropic
import json, os
import anthropic

client = anthropic.Anthropic(default_headers={"Apostille-Tab": os.environ["APOSTILLE_TAB"]} if os.environ.get("APOSTILLE_TAB") else None)
model = os.environ.get("RECIPE_MODEL", "claude-haiku-5-5")
raw = client.messages.with_raw_response.create(model=model, max_tokens=64, messages=[{"role": "user", "content": "Is 7919 prime? One word."}])
msg = raw.parse()
text = "".join(b.text for b in msg.content if b.type == "text")
print(json.dumps({"recipe": "anthropic-python", "text": text, "id": raw.headers.get("apostille-id")}))
