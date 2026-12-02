# Recipe: LangChain (Python). ChatAnthropic takes base_url and default_headers.
#   pip install langchain-anthropic
# LangChain does not expose response headers: find the receipt by your tab on the Register (GET /v1/receipts?tab=<your tab>).
import json, os
from langchain_anthropic import ChatAnthropic

llm = ChatAnthropic(
    model=os.environ.get("RECIPE_MODEL", "claude-haiku-5-5"),
    max_tokens=64,
    base_url=os.environ["ANTHROPIC_BASE_URL"],
    default_headers={"Apostille-Tab": os.environ["APOSTILLE_TAB"]} if os.environ.get("APOSTILLE_TAB") else None,
)
m = llm.invoke("Is 7919 prime? One word.")
print(json.dumps({"recipe": "langchain-python", "text": m.content if isinstance(m.content, str) else "".join(c.get("text", "") for c in m.content), "id": None}))
