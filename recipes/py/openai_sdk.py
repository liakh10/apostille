# Recipe: OpenAI Python SDK. The client reads OPENAI_BASE_URL.
#   pip install openai
import json, os
from openai import OpenAI

client = OpenAI(default_headers={"Apostille-Tab": os.environ["APOSTILLE_TAB"]} if os.environ.get("APOSTILLE_TAB") else None)
raw = client.chat.completions.with_raw_response.create(model=os.environ.get("RECIPE_OPENAI_MODEL", "gpt-6-mini"), max_tokens=32, messages=[{"role": "user", "content": "Is 7919 prime? One word."}])
c = raw.parse()
print(json.dumps({"recipe": "openai-python", "text": c.choices[0].message.content, "id": raw.headers.get("apostille-id")}))
