# BuyDesk: every feature

Taken from the code on branch claude/buydesk-forge-app and checked on the one-atlas-xozg site (demo mode on).

## Admin settings (Jira admin page)
- Five setup steps: project and work type; currency and budget period; cost centers (code, name, budget per period, owner, Finance approver, Jira groups); policy; roles.
- Policy preview: tests an amount and cost center without saving.
- MCP endpoint address shown for outside AI clients.
- Demo mode: one person plays every role, segregation checks off, decisions tagged demo_mode, warning banner on every panel.
- Demo data: load or remove sample requests, with a picker for who plays each role.

## Dashboard page (BuyDesk in Apps)
- Overview: budget, spent, committed and remaining per cost center as a chart and table; requests by state with totals; requests waiting longer than the reminder threshold.
- Requests: full list with state, cost center, requester, total, created date and source badge; filters for state, cost center, source, requester and dates.
- Approvals: what waits for you, with Approve and Reject behind a confirm box.

## Issue panel (on each request's Jira issue)
- Header with state, total, need-by, requester, cost center, and the buttons that state allows.
- Draft: Edit, Add quote, Submit, Cancel request. Pending: Approve, Reject, Request changes (approver), Edit or Withdraw (requester). Approved: Create PO, Cancel. Ordered: Record receipt (partial allowed), Cancel. Received with a variance: Accept variance (Finance), Close.
- Budget box: "remaining after this request" before submit, "remaining (this request included)" after.
- Policy box with each required approval, blockers and warnings.
- Lines and quotes tables; Compare quotes and Select quote dialogs.
- Approval trail, three-way match box, last 10 audit events with source badge (Person, Rovo, MCP, System).
- Every action opens a confirm dialog showing its effect; reject and request changes need a comment; over-budget approval needs an override note.
- BuyDesk writes Jira labels and comments at key moments.

## Rovo agent
- BuyDesk agent with 12 actions and two skills: buy-something and review-and-approve.
- Starters: I need to buy something; What is waiting for my approval?; How much budget is left for Design?; What is the status of BD-0007?
- Submit, decide, create PO and record receipt need confirm=true and a clear yes in chat.

## MCP server
- Seven read or draft tools: get budget status, check policy, draft request, add line, compare quotes, request status, my approvals.
- Cannot submit or approve. Draft calls take a client request id so retries don't duplicate.

## Rules
- Policy: owner approval always; Finance above 5,000 or over budget (override note); Executive above 25,000; Security for Software or SaaS; 2 quotes above 2,000, 3 above 10,000; past need-by blocks, under 7 days warns; same requester, vendor and total within 7 days warns.
- Approval chain: owner, Security, Finance, Executive, one step at a time; self-approval escalates; steps can be reassigned.
- States: Draft, Pending approval, Changes requested, Approved, Ordered, Partially received, Received, Closed, Rejected, Cancelled, plus Withdraw. A material edit resets approvals.
- Quote comparison: ranked by total, warnings for late delivery, expiring quotes and empty terms; picks the cheapest without a delivery warning and names an alternative within a 10% premium; Forge LLM writes the reason (max 120 words, numbers checked, template fallback).
- Three-way match: PO within 2% of approved total, received quantity equals ordered, value variance within tolerance; otherwise Finance accepts the variance.
- Jobs: daily reminder after 48 hours (once per step per 48 hours), hourly repair of failed Jira writes, frequent migration job.
- Audit trail: append-only, actor and source on every event, CSV export for Finance and admins.
- Segregation of duties (demo mode off): the approver can't create the PO; whoever creates the PO can't record the receipt.

## One thing worth checking
- BD-0011 (ordered, 1 unit, 0 received) already shows "Match passes" with a 4,000 variance in its match box.
