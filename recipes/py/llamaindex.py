# Recipe: LlamaIndex (Python). The Anthropic LLM takes base_url and default_headers; nothing else changes.
#   pip install llama-index-llms-anthropic
# LlamaIndex does not expose response headers: find the receipt by your tab on the Register (`apostille receipt` / GET /v1/receipts?tab=).
import json, os
from llama_index.llms.anthropic import Anthropic

llm = Anthropic(
    model=os.environ.get("RECIPE_MODEL", "claude-haiku-5-5"),
    max_tokens=64,
    base_url=os.environ["ANTHROPIC_BASE_URL"],
    default_headers={"Apostille-Tab": os.environ["APOSTILLE_TAB"]} if os.environ.get("APOSTILLE_TAB") else None,
)
r = llm.complete("Is 7919 prime? One word.")
print(json.dumps({"recipe": "llamaindex", "text": str(r), "id": None}))
