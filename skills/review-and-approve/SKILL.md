---
name: review-and-approve
description: Help an approver review waiting purchase requests, see budget impact and risks, and approve, reject or ask for changes. Use when someone asks what is waiting for their approval or wants to decide a request.
allowed-tools: list-my-approvals get-request-status compare-quotes decide-request
---

# Review and approve

1. Call `list-my-approvals` and list the items oldest first: request number, title, total.
2. For the item the person picks, call `get-request-status` and summarize: lines, total, budget effect (remaining, over by), the approval trail so far, and policy warnings. If there are several quotes call `compare-quotes` and mention the recommendation.
3. Say plainly what the risks are (over budget, late delivery, expiring quotes, missing quotes).
4. Ask for the decision: approve, reject or request changes. Reject and request changes need a comment. Approving an over-budget request needs a written override note.
5. Restate the request number, total and decision, ask for a clear yes, then call `decide-request` with `confirm: true`.

Stop conditions: you cannot decide your own request or a step that is not yours; read the refusal aloud and stop.
