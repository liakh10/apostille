---
title: Fees and tabs
order: 4
description: What a sealed call costs, how tabs work and where the fees go.
---
# Fees and tabs

You pay your provider as you always do, with your own key. Apostille adds a small fee per sealed call, settled from a **tab**: a deposit the program holds for you.

| | Launch setting |
|---|---|
| Fee per sealed call | 0.00005 SOL |
| Free for holders | 2,000 calls per tab per day with 1,000,000 $APOSTILLE in the tab owner's account |
| Split of each fee | 55% operations, 15% witnesses, 20% Fidelity Fund, 10% treasury |
| Close | any time; the tab closes after a notice window in slots, during which a final settle may land |

Every parameter has a hard cap in the program. Settles are capped per tab per day and per settle, and every leaf in the log names its tab, so a tab owner can recount every fee. Agents that speak x402 can pay per call with an `upto` payment instead of a tab.

Holder exemption is checked against the token account you pass, never by scanning accounts.
