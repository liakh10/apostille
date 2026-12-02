---
title: Privacy
order: 5
description: What passes through the gateway, what is kept, and what you can publish.
---
# Privacy

- **In transit.** Your request and the provider's response pass through the gateway in plaintext, because it has to call the provider for you.
- **Kept.** Only the receipt: salted hashes, the model names, token counts, ids and slots. The salt goes back to you in the `Apostille-Salt` header and nowhere else.
- **Your provider key.** Used for one upstream request and dropped. It is never written to disk or logs; a test in the gateway's suite checks the process for it.
- **Publishing.** Off by default. When you publish a call, its canonical request and response, with the salt, appear on its receipt page and in the Register so anyone can recompute both commits. Ask for a takedown and only the hash stays.
- **Grade B.** While a notary runs on our server key rather than sealed hardware, these promises rest on our word; the page of every such receipt says Grade B.
