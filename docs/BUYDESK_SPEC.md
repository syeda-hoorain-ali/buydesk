

# BuyDesk: Product and Technical Spec
 · 

## 1. Overview
BuyDesk is a Forge app for Jira Cloud. A person raises, checks, routes and tracks a purchase by talking to a Rovo agent, and an external coding agent (Claude Code, Cursor) can prepare the same request over MCP. Every budget and policy check runs inside Atlassian.
Problem. Purchase approvals still run on email and spreadsheets. Marketplace procurement apps exist (Raley Procurement, Procuro, Checkout) but they are portal- and form-driven: the requester must know the right form, the cost center and who approves.
Goals

G1. A request goes from first sentence to approved purchase order in one conversation.

G2. Budget and policy are checked before any approver sees the request.

G3. The same capabilities are reachable from external agents, while humans keep the submit and approve decisions.

G4. The app can be listed on the Marketplace, is Runs on Atlassian eligible (no external egress) and is Jira-only.
Users
 | 
Role | 
What they do in BuyDesk
 | 
Requester | 
Describes a need, reviews the draft, submits
 | 
Approver (cost center owner) | 
Reviews budget impact and quotes, approves, rejects or requests changes
 | 
Finance reviewer | 
Second approver when policy requires it; approves budget overrides
 | 
Procurement officer | 
Creates the purchase order, records receipts
 | 
Jira admin | 
Configures cost centers, budgets, policy and the target Jira project
Codegeist fit
 | 
Item | 
How BuyDesk meets it
 | 
Category | 
Business Teams (finance and procurement)
 | 
Bonus: Best Agents | 
rovo:agent with actions, plus a rovo:skill playbook
 | 
Bonus: Best Atlassian MCP | 
rovo:mcp exposing seven tools to Rovo and to external MCP clients
 | 
Bonus: Marketplace | 
Listing or review ticket for the Forge app, free license, Runs on Atlassian
 | 
Forge requirement | 
Hosted functions, Forge SQL, Forge LLMs, UI Kit and Custom UI; no external services

## 2. Scope
Scope is tiered. P0 must work for the demo and the submission. P1 ships if P0 is stable. P2 is listed only so it is not built by accident.
 | 
Tier | 
Capability
 | 
P0 | 
Rovo agent intake: draft a purchase request from chat
 | 
P0 | 
Budget check per cost center and period (committed, spent, remaining)
 | 
P0 | 
Policy engine: required approvers, quote rules, override rules
 | 
P0 | 
Sequential approval flow with approve, reject, request changes
 | 
P0 | 
Seven MCP tools (see section 7)
 | 
P0 | 
Jira issue panel showing the request, budget impact, approvals and actions
 | 
P0 | 
Admin page: Jira project mapping, cost centers, budgets, policy, currency
 | 
P0 | 
Append-only audit trail for every state change
 | 
P1 | 
Quote capture and comparison with a Forge LLM rationale
 | 
P1 | 
Purchase order record and printable PO view
 | 
P1 | 
Goods receipt (partial allowed) and three-way match
 | 
P1 | 
Global page dashboard: budget versus committed versus spent per cost center
 | 
P1 | 
Daily reminder for approvals pending longer than the configured hours
 | 
P1 | 
rovo:skill playbooks for requester and approver flows
 | 
P2 | 
Approver delegation, parallel approval steps, recurring purchases
 | 
P2 | 
PDF quote parsing
Non-goals

Payments, invoicing, ERP or accounting integration.

Multi-currency conversion: one currency per installation.

Confluence, Jira Service Management portals or any non-Jira product (Jira-only compatibility).

Email sent from the app, vendor-facing portals, tax calculation.

Any external service or egress; everything runs on Forge.

## 3. Personas and golden journey
The demo follows one request through four demo accounts in under five minutes. All figures below are the seed data for the demo site.
Seed data
 | 
Item | 
Value
 | 
Currency | 
USD
 | 
Cost center | 
Design (owner Omar), current quarter (the one that contains the seed date)
 | 
Design budget | 
20,000
 | 
Spent (received) | 
11,200
 | 
Committed (approved, not received) | 
4,300
 | 
Remaining | 
4,500
 | 
Policy | 
Over 5,000: owner plus Finance. Over remaining budget: Finance override required. Over 2,000: two quotes
Dates are relative. Every seed date is computed from the day the seed button runs, so the demo works on any recording day. The need-by date in the journey is seed date + 14 days. Historical requests get submit dates between the start of the current quarter and the seed date, so they count against the current period.
Dummy history. The seed button loads these requests so the spent and committed figures above come from real rows, and the dashboard, filters and audit trail are not empty on camera.
 | 
Request | 
Cost center | 
Item | 
Total (USD) | 
State
 | 
BD-0001 | 
Design | 
Figma licenses, annual | 
3,600 | 
CLOSED
 | 
BD-0002 | 
Design | 
4 monitors | 
2,400 | 
CLOSED
 | 
BD-0003 | 
Design | 
5 drawing tablets | 
1,700 | 
CLOSED
 | 
BD-0004 | 
Design | 
Usability study panel | 
3,500 | 
CLOSED
 | 
BD-0005 | 
Design | 
Font license | 
1,300 | 
APPROVED
 | 
BD-0006 | 
Design | 
Studio lights | 
3,000 | 
ORDERED
 | 
BD-0007 | 
Design | 
Stock photo plan | 
900 | 
DRAFT
 | 
BD-0008 | 
Design | 
Conference tickets | 
2,200 | 
REJECTED
Design spent = BD-0001 to BD-0004 = 11,200. Design committed = BD-0005 + BD-0006 = 4,300. BD-0007 matches the conversation starter “What is the status of BD-0007?”. Two more cost centers give the dashboard something to compare: Engineering (budget 40,000, spent 18,500, committed 6,000) and Marketing (budget 15,000, spent 12,800, committed 1,500, shown close to its limit). Each has three to five seed requests that add up to those figures. A second button removes all seed rows.
Demo accounts. Four Jira accounts, each with its role in the display name so the video reads without narration. The panel and approval trail show approvers as name plus role.
 | 
Display name | 
BuyDesk role | 
In the golden journey
 | 
Maya (Requester) | 
Requester, member of the Design group | 
Asks, adds quotes, submits
 | 
Omar (Design Owner) | 
Design cost center owner, step 1 approver | 
Approves step 1
 | 
Sana (Finance) | 
Finance approver | 
Approves with the override note, records the receipt
 | 
Priya (Procurement, Admin) | 
Procurement officer and Jira admin | 
Configures the app, loads seed data, creates the PO
This split keeps every segregation rule in section 11.2 switched on: Priya creates the PO but did not approve it, and Sana records the receipt but did not create the PO.
Golden journey

Ask. Maya (requester) tells the BuyDesk agent: “I need 5 laptops for the design team, needed in two weeks.” The agent asks one question (preferred vendor or none), then creates a draft and a Jira work item. It replies with the draft, the budget impact and the policy outcome.

Budget and policy. The agent states: remaining 4,500, this request is estimated at 6,250 at 1,250 each, so it is 1,750 over budget; Finance override and two quotes are required.

Quotes. Maya pastes three vendor quotes into chat. The agent stores them and compares: Vendor A 6,250 (14 days), Vendor B 5,900 (21 days), Vendor C 6,550 (7 days). B is cheapest, but its 21-day delivery misses the need-by date 14 days away. Following section 8.4, the agent recommends A, which arrives in time for 350 more (5.9 percent), and names B as the cheaper but late option.

Submit. Maya says “submit with Vendor A.” The request moves to pending approval, and the issue panel shows the approval chain: Omar, then Sana (Finance).

Approve in chat. Omar asks the agent “what is waiting for me?”, reviews the summary and approves. Sana approves with the override note “Q1 equipment reserve.”

Purchase order. Priya (procurement) says “create the PO.” The PO record is created and linked to the work item.

Receive. Sana records 5 of 5 received. The three-way match passes, the request closes, and the dashboard moves 6,250 from committed to spent.

MCP clip (20 seconds). In Claude Code a developer types “I need a staging license, 1,200 a year.” Claude Code calls check-policy, then draft-request. A draft appears in Jira with the budget check done. A human opens it and clicks Submit.
Design rule shown in the demo: agents can ask and prepare; only people submit and approve.

## 4. Functional requirements
Each requirement is testable. Money is in the install currency, stored as integer minor units.
Intake and drafting
 | 
ID | 
Requirement | 
Tier
 | 
FR-01 | 
The agent creates a draft from natural language with title, at least one line (description, quantity, unit price), cost center and need-by date. If fields are missing it asks at most two follow-up questions, then saves the draft with the blanks flagged. | 
P0
 | 
FR-02 | 
Each draft creates one Jira work item in the configured project with the label buydesk and summary [BD-0001] <title>. Request numbers are unique and sequential per installation. | 
P0
 | 
FR-03 | 
The cost center defaults from the requester’s Jira group, using the admin mapping. If none or more than one matches, the agent asks. | 
P0
 | 
FR-04 | 
A request has 1 to 50 lines. A line has description, integer quantity of at least 1, unit price of 0 or more, optional vendor and category. | 
P0
 | 
FR-05 | 
The requester can edit a draft freely until it is submitted. | 
P0
Budget and policy
 | 
ID | 
Requirement | 
Tier
 | 
FR-06 | 
Budget status for a cost center and period returns budget, spent, committed, remaining and an as-of timestamp. | 
P0
 | 
FR-07 | 
Request impact compares the request total with remaining budget and flags overBudget with the amount over. | 
P0
 | 
FR-08 | 
Committed counts only requests in PENDING_APPROVAL, APPROVED, ORDERED or PARTIALLY_RECEIVED, and excludes the request being evaluated. | 
P0
 | 
FR-09 | 
check-policy returns required approval steps, required quote count and warnings, and writes nothing. | 
P0
 | 
FR-10 | 
Policy is re-evaluated on draft creation, line change, quote selection and submit. The result is stored with the request. | 
P0
 | 
FR-11 | 
A rule has severity block or warn. Submit fails while any block rule is unmet. | 
P0
Approval
 | 
ID | 
Requirement | 
Tier
 | 
FR-12 | 
Only the requester can submit, from the issue panel or the Rovo agent. No MCP tool can submit. | 
P0
 | 
FR-13 | 
Approval steps run in order. When a step opens, the app adds a Jira comment that mentions the approver. | 
P0
 | 
FR-14 | 
A requester cannot approve their own request, and one person cannot approve two steps of the same request. Admin can switch the second rule off. | 
P0
 | 
FR-15 | 
Decisions are approve, reject or request changes. Reject and request changes require a comment. Request changes returns the request to the requester. | 
P0
 | 
FR-16 | 
Each decision stores account, time, comment and source (rovo, panel). | 
P0
 | 
FR-17 | 
After the first approval, a change to quantity, unit price, vendor or cost center resets all approvals and restarts at step 1 with the reason recorded. | 
P0
Quotes, order and receipt
 | 
ID | 
Requirement | 
Tier
 | 
FR-18 | 
A quote stores vendor, lines or total, delivery days, terms and valid-until date. It can be added from chat text or the panel. | 
P1
 | 
FR-19 | 
Compare returns a normalized table (total, unit price, delivery days against need-by, validity, terms) ranked by total cost, with delivery and validity warnings. A Forge LLM writes a rationale of at most 120 words that cites only stored values. | 
P1
 | 
FR-20 | 
Selecting a quote copies its prices into the lines after the requester confirms. | 
P1
 | 
FR-21 | 
A purchase order can be created only from an APPROVED request. Numbers are PO-0001, one PO per request in v1. | 
P1
 | 
FR-22 | 
A receipt records quantity per line. Partial receipts are allowed. Received quantity cannot exceed ordered quantity. | 
P1
 | 
FR-23 | 
Three-way match compares approved total, PO total and received value. Default tolerance is 2 percent on value and 0 on quantity. A mismatch raises a flag on the issue and the dashboard. | 
P1
 | 
FR-24 | 
When all lines are received and the match passes, or Finance accepts the variance, committed moves to spent and the request closes. | 
P1
MCP, admin, audit, dashboard
 | 
ID | 
Requirement | 
Tier
 | 
FR-25 | 
Seven tools are reachable from Rovo agents in Rovo Studio and, once an admin enables them, from external MCP clients. | 
P0
 | 
FR-26 | 
No MCP tool can submit, approve, reject or create a PO. | 
P0
 | 
FR-27 | 
MCP write tools accept clientRequestId. The same id returns the same draft and creates nothing new. | 
P0
 | 
FR-28 | 
The admin page configures Jira project, work type, currency, cost centers (owner, groups), budgets per period, policy and match tolerance. | 
P0
 | 
FR-29 | 
If setup is incomplete, agent and tools return NOT_CONFIGURED and name the admin page. Nothing is written. | 
P0
 | 
FR-30 | 
Every state change, decision, policy result and write call is stored as an append-only audit event with actor, source (rovo, mcp, panel, system) and optional clientLabel. | 
P0
 | 
FR-31 | 
The audit trail is visible in the panel and exportable as CSV by Finance and admins. | 
P1
 | 
FR-32 | 
A global page shows budget bars per cost center, a requests table with filters, and the current user’s approval queue. | 
P1
 | 
FR-33 | 
A daily scheduled job comments on approvals pending longer than the configured hours. | 
P1

## 5. Data model
Storage is Forge SQL (the sql module, engine mysql), because requests, lines, approvals and receipts are relational and the budget figures are aggregates. Documented per-query limits: 16 MiB memory, 1 MiB request size, 62.5 seconds of query time per minute. Total storage limits per install were not retrieved and must be checked before build. Adding sql or llm to an existing app forces a major version upgrade with admin approval, so both are declared in the first version.
Rules

Money is BIGINT minor units. One currency per install, set in settings.

Timestamps are UTC DATETIME. Dates such as need-by are DATE.

A request counts against the budget period that contains its submit date.

Jira holds the conversation anchor and labels; SQL is the source of truth for money and status.

The app sets exactly one state label on the work item, bd-<state> (for example bd-pending-approval), and removes the previous one, so JQL works without custom fields. When a request ends (REJECTED, CANCELLED or CLOSED) the app also moves the work item to a finished Jira status: one whose name fits (Cancelled or Rejected for a request that does not go ahead, Purchased or Received for a closed one, otherwise Closed, Done or Resolved). If the workflow offers no fitting move or refuses it, the Jira status stays as it is.

Migrations are idempotent and run through the Forge migration runner. An ensureMigrated() guard runs at the start of every cold invocation, and the same function is mapped to an hourly scheduled trigger.
Entities
 | 
Table | 
Key columns
 | 
settings | 
key PK, value JSON (project key, work type, currency, tolerance, reminder hours, policy JSON)
 | 
cost_centers | 
id, code unique, name, owner_account_id, finance_account_id
 | 
cost_center_groups | 
cost_center_id, jira_group_name
 | 
budgets | 
id, cost_center_id, period_start, period_end, amount_minor; unique (cost_center_id, period_start)
 | 
requests | 
id, request_no unique, issue_key unique, title, requester_account_id, cost_center_id, need_by, status, total_minor, policy_snapshot JSON, selected_quote_id, source, client_request_id unique nullable, version, submitted_at, created_at, updated_at
 | 
request_lines | 
id, request_id, line_no, description, quantity, unit_price_minor, vendor, category
 | 
quotes | 
id, request_id, vendor, total_minor, lines JSON, delivery_days, terms, valid_until, raw_text (capped at 20,000 characters), added_by
 | 
approval_steps | 
id, request_id, step_no, role (owner, finance, executive, security), approver_account_id, status (waiting, open, approved, rejected, changes_requested, skipped; changes_requested is a documented addition: the status of the step whose approver used Request changes), decided_at, comment, source
 | 
purchase_orders | 
id, request_id unique, po_no unique, vendor, total_minor, terms, issued_at, issued_by
 | 
receipts | 
id, po_id, line_id, quantity, received_at, received_by
 | 
audit_events | 
id auto, request_id nullable, at, actor_account_id, source, client_label, event_type, payload JSON
Derived budget figures for a cost center and period:
Integrity

requests.version is incremented on every write. Writers send the version they read; a mismatch returns CONFLICT and the caller re-reads.

audit_events is append-only. Application code has no UPDATE or DELETE statement against it; a repository wrapper exposes insert and list only.

client_request_id is unique per install, which makes MCP draft creation idempotent.

## 6. Rovo agent spec
One agent, buydesk-agent, named “BuyDesk” (limit 30 characters). It uses twelve actions and two skills. The prompt lives in a resource file, not inline, to keep the manifest small.
Constraints from the platform that shape the design:

Action inputs allow only string, integer, number and boolean. There are no arrays or objects, so a multi-line request is built with a draft call plus repeated add-request-line calls.

Input values come from the LLM and can be wrong. Authorization never reads an input; it reads context.accountId and checks the stored request.

Agents triggered by automation rules do not invoke CREATE, UPDATE, DELETE or TRIGGER actions. BuyDesk is a chat agent, so this is acceptable.

An action handles up to 5 MB of data. Handlers return compact JSON, never full audit history.

The skills property of rovo:agent and the rovo:skill module are Preview. The agent must work without skills; skills only improve consistency.
Actions
 | 
Key | 
Verb | 
Inputs (all flat) | 
Returns
 | 
get-budget-status | 
GET | 
costCenter (string, optional), period (string, optional, 2027-Q1 or 2027-02) | 
budget, spent, committed, remaining, asOf
 | 
check-policy | 
GET | 
costCenter, totalAmount (number), category (string, optional), quoteCount (integer, optional) | 
approval steps, required quotes, warnings, overBudget, amountOver
 | 
draft-request | 
CREATE | 
title, description, quantity (integer), unitPrice (number), vendor (optional), costCenter (optional), needBy (string, YYYY-MM-DD), justification (optional), clientRequestId (optional) | 
request number, issue key, totals, policy result, budget impact
 | 
add-request-line | 
UPDATE | 
requestNo, description, quantity, unitPrice, vendor (optional) | 
updated totals and policy result
 | 
add-quote | 
CREATE | 
requestNo, vendor, totalAmount, unitPrice (optional), deliveryDays (integer), terms (optional), validUntil (optional), rawText (optional) | 
quote id, count of quotes
 | 
compare-quotes | 
GET | 
requestNo | 
ranked table, warnings, rationale
 | 
submit-request | 
UPDATE | 
requestNo, selectedQuoteId (optional), confirm (boolean, must be true) | 
status, first approver
 | 
list-my-approvals | 
GET | 
none | 
open approval steps for the caller
 | 
decide-request | 
UPDATE | 
requestNo, decision (approve, reject, changes), comment, confirm (boolean, must be true) | 
new status, next approver
 | 
create-purchase-order | 
CREATE | 
requestNo, terms (optional), confirm (boolean) | 
PO number
 | 
record-receipt | 
CREATE | 
requestNo, lineNo (integer), quantity (integer) | 
received totals, match result
get-request-status (input requestNo, GET) is the twelfth action. It returns the summary the issue panel shows: lines, totals, quotes, approval steps, policy result and budget impact.
Confirmation pattern. There is no platform confirmation property on actions. BuyDesk enforces confirmation in two ways: write actions that spend or decide (submit-request, decide-request, create-purchase-order) require confirm: true, and the prompt tells the agent to restate the summary and wait for an explicit yes before setting it. If confirm is not true the handler returns CONFIRMATION_REQUIRED and a summary.
Prompt (resource prompts/buydesk.txt)
Conversation starters: “I need to buy something”, “What is waiting for my approval?”, “How much budget is left for Design?”, “What is the status of BD-0007?”
Follow-up prompt: “Suggest up to two next steps, such as comparing quotes, submitting, or checking budget.”
Skills (P1)
 | 
Skill key | 
Directory | 
Tools it depends on | 
Purpose
 | 
buy-something | 
skills/buy-something | 
draft-request, add-request-line, check-policy, add-quote, compare-quotes, submit-request | 
Playbook for the requester path in step order
 | 
review-and-approve | 
skills/review-and-approve | 
list-my-approvals, get-request-status, compare-quotes, decide-request | 
Playbook for approvers: summarize, show risks, decide
Each SKILL.md has a one-line description, the ordered steps, and the stop conditions. Skill names stay under 55 characters, as the platform will enforce from 5 January 2027.

## 7. MCP tool spec
The app declares one rovo:mcp module, buydesk-mcp, with the server name “BuyDesk” (limit 30 characters). It lists seven actions as tools. The platform allows at most one rovo:mcp module per app and 50 tools per server. Tools run on the same Forge actions the Rovo agent uses, so behavior is identical on both surfaces.
Principle: agents prepare, people decide. The tools that submit, approve, reject, create a purchase order, record a receipt or add quote text are not in the MCP list. An external agent can check policy and budget, create a draft and read status. A person submits from the issue panel or from Rovo chat.
Tools exposed
 | 
Tool (action key) | 
Writes | 
Inputs | 
Output data
 | 
check-policy | 
no | 
costCenter, totalAmount, category?, quoteCount? | 
approvalSteps[], quotesRequired, warnings[], overBudget, amountOver
 | 
get-budget-status | 
no | 
costCenter?, period? | 
budget, spent, committed, remaining, asOf
 | 
draft-request | 
yes | 
title, description, quantity, unitPrice, vendor?, costCenter?, needBy, justification?, clientRequestId? | 
requestNo, issueKey, total, policy, budgetImpact, nextStep
 | 
add-request-line | 
yes | 
requestNo, description, quantity, unitPrice, vendor? | 
total, policy, budgetImpact
 | 
get-request-status | 
no | 
requestNo | 
request summary
 | 
list-my-approvals | 
no | 
none | 
items[] of open steps for the caller
 | 
compare-quotes | 
no | 
requestNo | 
rows[], warnings[], rationale
Inputs follow the platform rule: string, integer, number, boolean only. Dates are YYYY-MM-DD strings. Amounts are decimals in the install currency in the tool interface and converted to minor units inside the handler.
Response envelope (all tools):
On failure ok is false, data is null and error is { "code", "message" }. Messages are written for an agent to read aloud.
 | 
Error code | 
Meaning
 | 
NOT_CONFIGURED | 
Admin setup incomplete; names the admin page
 | 
FORBIDDEN | 
Caller may not read or change this request
 | 
NOT_FOUND | 
Unknown request number or cost center
 | 
VALIDATION | 
Missing or invalid input; message names the field
 | 
CONFLICT | 
Request changed since read; caller re-reads
 | 
RATE_LIMITED | 
More than 30 write calls from one account in 10 minutes
 | 
CONFIRMATION_REQUIRED | 
A write action was called without confirm: true (agent-only actions)
Identity and authorization. Handlers use asApp for Jira and storage calls and decide access from context.accountId plus the stored request (requester, approver or Finance/admin role). Tool paths do not depend on asUser: a community report says asUser tools in rovo:mcp return MCP_UNAUTHENTICATED (“User consent required”) and the consent does not persist. Day-one spike S1 confirms this on the dev site.
Source attribution. The runtime’s attribution metadata for MCP-invoked tools was described by the Atlassian RFC as not fully specified. Handlers record the invocation source if the runtime provides it, otherwise tool. draft-request does not take a clientLabel: an action has at most 10 inputs and justification needs the place. The clientLabel column stays for older requests; it is informational and never used for access decisions.
Connecting external clients (Preview)

A site or org admin opens Atlassian Administration, then Apps, Sites, the site, Connected apps, selects BuyDesk and turns on the tools to expose. This is per installation.

The client’s remote MCP configuration points to https://mcp.atlassian.com/forge/<appId>, where <appId> is the UUID portion of app.id in manifest.yml.

On first connect the user passes an OAuth 2.1 consent screen, picks the site and approves the scopes and tools. Calls are limited by that user’s permissions.
Because judges install the app on their own sites, the submission text and README repeat step 1 in two lines.
Compatibility constraint. BuyDesk declares Jira as its only product. A community report shows that an app connected to both Jira and Confluence can be rejected on the external endpoint with “not allowed to expose its tools” even when exposure shows as enabled; removing the Confluence connection fixed it.
Limits to respect. Keep tool descriptions under about 100 tokens each, because Rovo loads name and short description first. Return under 100 KB per call. Forge functions time out at 55 seconds, so compare-quotes calls the LLM once, with a 20-second internal timeout and a deterministic fallback when it fails.

## 8. Budget, policy and approval logic
All decisions in this section are deterministic code. The LLM never decides a budget, a policy outcome or an approval; it only writes the quote rationale (section 8.4).
8.1 Default policy (admin can edit every threshold; amounts below are in the install currency)
 | 
Rule | 
Condition | 
Effect | 
Severity
 | 
R1 Owner approval | 
total above 0 | 
Adds step owner | 
block
 | 
R2 Finance approval | 
total above 5,000, or request is over remaining budget | 
Adds step finance; over-budget needs a written override note on approval | 
block
 | 
R3 Executive approval | 
total above 25,000 | 
Adds step executive | 
block
 | 
R4 Security review | 
category is Software or SaaS | 
Adds step security | 
block
 | 
R5 Quotes | 
total above 2,000 needs 2 quotes; above 10,000 needs 3 | 
Submit fails until met | 
block
 | 
R6 Need-by date | 
in the past blocks; under 7 days away warns | 
Message to requester | 
block or warn
 | 
R7 Duplicate | 
same requester, vendor and total within 7 days | 
Warning with link to the earlier request | 
warn
Policy is stored as JSON in settings. Example fragment (amounts in minor units):
8.2 Approval chain

Evaluate rules; take the union of required steps.

Order steps owner, security, finance, executive.

Resolve each step to a person: owner is the cost center owner; finance is the cost center’s finance account, or the install default; security and executive come from settings.

If the resolved approver is the requester, escalate that step to the next higher step’s approver; if none exists, the step fails policy with a block message telling the requester to ask an admin.

Steps open one at a time. Approving opens the next. The last approval sets APPROVED.
8.3 State machine
 | 
From | 
Event | 
Actor | 
Guard | 
To
 | 
none | 
Draft created | 
requester (rovo, panel) or MCP client | 
cost center resolved | 
DRAFT
 | 
DRAFT | 
Submit | 
requester only | 
no block rule unmet; at least 1 line; need-by set | 
PENDING_APPROVAL
 | 
DRAFT | 
Cancel | 
requester | 
none | 
CANCELLED
 | 
PENDING_APPROVAL | 
Approve (not last step) | 
open-step approver | 
not requester; comment required if over budget | 
PENDING_APPROVAL, next step opens
 | 
PENDING_APPROVAL | 
Approve (last step) | 
open-step approver | 
same | 
APPROVED
 | 
PENDING_APPROVAL | 
Reject | 
open-step approver | 
comment | 
REJECTED
 | 
PENDING_APPROVAL | 
Request changes | 
open-step approver | 
comment | 
CHANGES_REQUESTED
 | 
PENDING_APPROVAL | 
Material edit | 
requester | 
quantity, unit price, vendor or cost center changed | 
PENDING_APPROVAL, steps reset to 1
 | 
CHANGES_REQUESTED | 
Resubmit | 
requester | 
policy rules pass | 
PENDING_APPROVAL, steps reset to 1
 | 
APPROVED | 
Create PO | 
procurement officer or Finance | 
PO total within tolerance of approved total | 
ORDERED
 | 
ORDERED, PARTIALLY_RECEIVED | 
Record receipt | 
procurement officer | 
quantity within ordered | 
PARTIALLY_RECEIVED or RECEIVED
 | 
RECEIVED | 
Close | 
system | 
match passes, or Finance accepts variance | 
CLOSED
 | 
APPROVED, ORDERED | 
Cancel | 
Finance or admin | 
reason | 
CANCELLED, commitment released
 | 
PENDING_APPROVAL, CHANGES_REQUESTED | 
Withdraw (documented addition, event WITHDRAW) | 
requester | 
none | 
CANCELLED, open step closed, commitment released
Documented addition: the WITHDRAW row was added during build so a requester can take back a request that is waiting for approval or was sent back, without asking Finance. It appears in `src/domain/stateMachine.js` as event WITHDRAW.
REJECTED, CLOSED and CANCELLED are terminal. Every transition runs inside one SQL transaction that updates the request (checking version), the step, the audit event and, after commit, the Jira label and comment. If the Jira call fails, the transition stays committed and a repair job retries the label and comment (section 11).
8.4 Quote comparison

Normalize each quote to total cost in minor units and delivery days.

Rank by total ascending. Warn when delivery days exceed the days left until need-by, when validUntil is within 3 days or past, and when terms are empty.

The recommendation is the lowest total with no delivery warning. If the cheapest has a delivery warning and another quote avoids it for a premium of 10 percent or less, both are named.

The LLM receives only the ranked JSON and must return at most 120 words. The handler rejects the text if it contains any number not present in the input, and falls back to a fixed template.

Quote text is untrusted input. It is passed to the model as quoted data inside delimiters, and the output is never executed or used to set an amount.
8.5 Three-way match
 | 
Check | 
Pass condition
 | 
Approved total versus PO total | 
PO total is at most approved total plus tolerance (default 2 percent)
 | 
PO quantity versus received quantity | 
Received equals ordered on every line (tolerance 0)
 | 
PO value versus received value | 
Difference within tolerance
A failed check sets the flag matchVariance with the numbers and keeps the request in RECEIVED until Finance accepts or an adjustment is recorded.
8.6 Reminders (P1). A daily scheduled trigger finds steps open longer than the configured hours (default 48) and adds one Jira comment mentioning the approver, at most once per 48 hours per step.

## 9. UI spec
Three surfaces. All read and write through resolver or action functions that call the same domain layer as the agent and MCP tools, so rules live in one place.
9.1 Issue panel (jira:issuePanel, UI Kit)
Shown on work items that carry the buydesk label. UI Kit with render: native and a resource, no function property. The panel loads get-request-status and renders by role and state.
 | 
Area | 
Content
 | 
Header | 
Request number, state lozenge, total, need-by date, requester
 | 
Budget strip | 
Budget, spent, committed, remaining, and the effect of this request (after). Red text and a lozenge when over budget
 | 
Policy box | 
Required steps with a status icon each, unmet rules with the exact message, warnings
 | 
Lines | 
Table: description, quantity, unit price, line total, vendor
 | 
Quotes | 
Table: vendor, total, days, valid until, terms. Add-quote form (vendor, total, delivery days, terms, optional pasted text). Compare button (P1) shows the ranked result and rationale
 | 
Approval trail | 
Steps with approver name and role, decision, time, comment
 | 
Match (after order) | 
Ordered, received, variance, flags
 | 
Activity | 
Last 10 audit events, with a source badge per event: Person (panel), Rovo, MCP, System
Buttons by role and state (only valid ones render; the server re-checks every click):
 | 
State | 
Requester | 
Open-step approver | 
Procurement / Finance
 | 
DRAFT | 
Edit lines, Add quote, Submit, Cancel | 
none | 
none
 | 
PENDING_APPROVAL | 
Edit (resets approvals), Cancel (withdraws) | 
Approve, Reject, Request changes | 
none
 | 
CHANGES_REQUESTED | 
Edit, Add quote, Resubmit, Cancel (withdraws) | 
none | 
none
 | 
APPROVED | 
none | 
none | 
Create PO
 | 
ORDERED, PARTIALLY_RECEIVED | 
none | 
none | 
Record receipt
 | 
RECEIVED | 
none | 
none | 
Accept variance, Close
Submit and decide open a confirmation modal that restates the number, total and effect before the call is sent. A decision with a comment field; the comment is required for Reject, Request changes and over-budget approvals.
9.2 Global page (jira:globalPage, Custom UI)
One jira:globalPage per app, with three sections.
 | 
Section | 
Content
 | 
Overview | 
Cards per cost center: budget, spent, committed, remaining as a stacked bar. Table of requests by state. List of requests waiting longer than the reminder threshold
 | 
Requests | 
Filterable table: state, cost center, requester, date range, source (Person (panel), Rovo, MCP, System). Row opens the work item
 | 
Approvals | 
The caller’s open steps, oldest first, with inline Approve and Reject and the same confirmation modal
Charts use a plain bar built with the page’s own components or a small chart library bundled in the app (no external requests). UI Kit chart components are not assumed available; this is verified in spike S6.
9.3 Admin page (jira:adminPage)
Visible to Jira administrators. Setup is complete only when all five steps are done; until then every action returns NOT_CONFIGURED.
 | 
Step | 
Fields
 | 
1 Project | 
Jira project and work type used for requests
 | 
2 Currency and fiscal periods | 
Currency code, period type (quarter or month), first period
 | 
3 Cost centers | 
Code, name, owner, finance approver, budget per period
 | 
4 Policy | 
The rules in section 8.1 with editable thresholds; preview box where an admin enters an amount and sees the resulting steps
 | 
5 Roles | 
Procurement officers (group), default Finance approver, Security and Executive approvers, reminder hours, match tolerance
The page also shows the MCP endpoint URL for this install and the two-line instruction to enable tools in Atlassian Administration. A button loads the demo seed data (section 3) into an empty install and a second button removes it.
9.4 Empty, loading and error states. Every table has an empty state with the next action. Every panel shows a skeleton while loading and a retry link on failure with the error code. Setup-incomplete is a banner linking to the admin page.
9.5 Accessibility and copy. Status is never conveyed by color alone (icon plus text). All buttons have text labels. Amounts are formatted with the install currency. Dates show the user’s locale.

## 10. Forge manifest, modules and scopes
This is a design skeleton, not a final file. Module keys, field names and limits come from the Forge manifest reference and the rovo:agent, rovo:mcp and action pages. Values marked verify must be checked with forge lint on day one because the Rovo modules are Preview and change.<
  runtime:
    name: nodejs26.x      # 22.x, 24.x and 26.x are available; 26 recommended
    memoryMB: 512         # allowed range 128-1024
  licensing:
    enabled: false        # only needed for paid apps
  rovo:                   # required once the app has rovo:skill or rovo:mcp
    tag: buydesk          # max 8 characters
    description: Raise, check and approve purchases against budget inside Jira.   # max 100
    keywords: [procurement, budget, approval]   # combined max 50 characters

modules:
  rovo:agent:
    - key: buydesk-agent
      name: BuyDesk                       # max 30 characters
      description: Raises purchase requests, checks budget and policy, tracks approvals.
      prompt: resource:agent-prompt;prompts/buydesk.txt
      conversationStarters:
        - I need to buy something
        - What is waiting for my approval?
        - How much budget is left for Design?
      actions:
        - get-budget-status
        - check-policy
        - draft-request
        - add-request-line
        - add-quote
        - compare-quotes
        - submit-request
        - get-request-status
        - list-my-approvals
        - decide-request
        - create-purchase-order
        - record-receipt
      skills: [buy-something, review-and-approve]   # Preview, verify
  rovo:skill:                                       # Preview, verify
    - key: buy-something
      source: { dir: skills/buy-something }
      dependencies: { tools: [draft-request, add-request-line, check-policy, add-quote, compare-quotes, submit-request] }
    - key: review-and-approve
      source: { dir: skills/review-and-approve }
      dependencies: { tools: [list-my-approvals, get-request-status, compare-quotes, decide-request] }
  rovo:mcp:
    - key: buydesk-mcp
      name: BuyDesk
      tools: [check-policy, get-budget-status, draft-request, add-request-line,
              get-request-status, list-my-approvals, compare-quotes]
  action:
    - key: draft-request
      name: Draft purchase request
      function: draft-request-fn
      actionVerb: CREATE
      description: Creates a draft purchase request and returns total, policy result and budget impact.
      inputs:
        title:       { title: Title, type: string, required: true, description: Short name of what is being bought }
        quantity:    { title: Quantity, type: integer, required: true, description: Units }
        unitPrice:   { title: Unit price, type: number, required: true, description: Price per unit in the install currency }
        needBy:      { title: Need by, type: string, required: true, description: Date as YYYY-MM-DD }
    # ...one action block per key listed above, same shape
  function:
    - key: draft-request-fn
      handler: actions/draft.handler
    - key: migrate-fn
      handler: db/migrate.handler
    - key: remind-fn
      handler: jobs/remind.handler
    - key: panel-resolver
      handler: ui/resolver.handler
  jira:issuePanel:
    - key: buydesk-panel
      title: BuyDesk
      icon: https://developer.atlassian.com/platform/forge/images/icons/issue-panel-icon.svg
      resource: panel-ui
      render: native
  jira:globalPage:
    - key: buydesk-page
      title: BuyDesk
      resource: page-ui
      resolver: { function: panel-resolver }
  jira:adminPage:                                   # verify module key
    - key: buydesk-admin
      title: BuyDesk settings
      resource: admin-ui
      resolver: { function: panel-resolver }
  scheduledTrigger:
    - key: remind-daily
      function: remind-fn
      interval: day
    - key: migrate-hourly
      function: migrate-fn
      interval: hour
  sql:
    - key: buydesk-db
      engine: mysql
  llm:
    - key: buydesk-llm
      model: [claude]

resources:
  - key: panel-ui
    path: src/ui/panel/index.jsx
  - key: page-ui
    path: static/page/build
  - key: admin-ui
    path: static/admin/build
  - key: agent-prompt
    path: prompts/buydesk.txt

permissions:
  scopes:
    - read:jira-work
    - write:jira-work
    - read:jira-user
    - storage:app          # verify whether SQL needs a scope; remove if not
  # no external fetch, no egress: required for Runs on Atlassian]]>
Notes on the skeleton

The agent gets all twelve actions; the MCP server gets the seven read-and-prepare actions only. The two lists are separate on purpose.

Action keys must stay under 64 characters each, and an MCP server may list at most 50 tools.

The llm module and sql module are in version 1. Adding either later triggers a major version upgrade that every admin must approve.

Only the scopes needed to create and label work items, read users and read project data are requested. forge lint is run after each module addition and the scope list is the lint output, not this list.

The external fetch permission is omitted. All compute and storage are Atlassian-hosted, which keeps the app eligible for the Runs on Atlassian badge.

Node runtime and CLI: Forge CLI 13.2.0 and earlier stop being supported on 3 February 2027, so the project starts on the latest CLI.

Non-production Forge environments are cleaned up after a time-to-live starting 1 February 2027; the Marketplace and judge installs use the production environment.
Forge APIs used
 | 
API | 
Use
 | 
@forge/sql | 
All reads and writes of request data, inside transactions
 | 
@forge/api asApp().requestJira | 
Create work item, add label, add comment, read project and groups
 | 
@forge/llm chat() | 
Quote rationale (one call), optional pasted-quote field extraction
 | 
@forge/bridge and UI Kit | 
Panel, pages, resolver invocation
 | 
@forge/resolver | 
Resolver functions for the global and admin pages
 | 
@forge/events | 
Optional queue for the repair job that retries failed Jira label or comment writes

## 11. Security, permissions, privacy and edge cases
11.1 Authorization matrix. Every handler checks the caller from context.accountId, never from an input. “Owner” is the cost center owner. “Finance” is the cost center’s finance account or a member of the Finance group.
 | 
Operation | 
Requester | 
Owner / open-step approver | 
Procurement | 
Finance | 
Jira admin
 | 
Create draft, add line or quote (own request) | 
yes | 
no | 
yes | 
yes | 
yes
 | 
Read a request | 
own | 
requests assigned to them | 
all | 
all | 
all
 | 
Submit | 
own only | 
no | 
no | 
no | 
no
 | 
Approve, reject, request changes | 
no | 
only the step open for them, not own request | 
no | 
only a Finance step | 
no
 | 
Create PO | 
no | 
no | 
yes | 
yes | 
no
 | 
Record receipt | 
no | 
no | 
yes | 
yes | 
no
 | 
Accept variance, cancel after approval | 
no | 
no | 
no | 
yes | 
yes
 | 
Edit settings, budgets, policy | 
no | 
no | 
no | 
no | 
yes
 | 
Read audit events | 
own request | 
requests assigned to them | 
all | 
all | 
all
The app also checks Jira browse permission on the work item through requestJira before showing a request in the panel.
11.2 Segregation of duties

A requester can never approve their own request, even if they hold the approver role.

The person who creates a PO cannot be the person who approved the request.

The person who records a receipt for a line cannot be the person who created its PO, unless an admin turns this check off in settings (small teams).
11.3 Untrusted input and prompt injection

Pasted quote text, attachment names and Jira comments are untrusted. They are passed to the model inside labelled delimiters as data, with an instruction that nothing inside them is an instruction.

LLM output is never executed and never writes a money value. The only LLM output stored is the 120-word rationale, validated as described in section 8.4.

Tool inputs are validated by schema in the handler: type, range (quantity 1 to 100,000; unit price above 0 and below 1,000,000,000 minor units), string length (title 120, description 2,000, comment 1,000), and date format.

A hallucinated or injected requestNo for a request the caller cannot see returns NOT_FOUND, the same as a request that does not exist, so request numbers cannot be probed.

confirm on write actions is a guard against accidental calls, not a security control. Authorization does not depend on it.
11.4 Data handling

All data stays in Forge SQL and Jira, hosted by Atlassian. The app makes no outbound network calls. LLM calls go through the Forge LLM module.

The app stores account IDs, never names or emails. Display names are resolved when rendering.

Quote raw_text is capped at 20,000 characters and is deleted when a request reaches a terminal state and the retention setting (default 12 months) has passed.

Uninstalling the app deletes Forge-hosted data according to Forge’s uninstall behavior. Admins who need the audit trail export it first (CSV export, FR-31, P1).

Atlassian moderation applies to LLM use. Prompts contain no secrets because the app holds none.
11.5 Audit trail. Every state change, decision, quote add, policy override, setting change and tool invocation writes one audit_events row with actor, source (rovo, mcp, panel, system), optional client_label, event type and a JSON payload of old and new values. Rows are insert-only. The issue panel’s activity list reads from this table.
11.6 Edge cases
 | 
Case | 
Behavior
 | 
Edit after approval started | 
A material edit (quantity, unit price, vendor, cost center) resets all steps to the first and records an audit event; the previous approvals stay in the trail marked superseded
 | 
Approver leaves or is deactivated | 
Step shows “approver unavailable”; Finance or an admin can reassign the step with a reason
 | 
Two requests use the last budget at once | 
Budget is evaluated inside a transaction at submit and at each approval; the second approval fails with an over-budget warning and needs the Finance override
 | 
Budget changes after submit | 
Existing commitments are not rewritten; the next evaluation uses the new budget and warns
 | 
Partial delivery | 
Receipts accumulate; state is PARTIALLY_RECEIVED until received equals ordered on every line; unreceived value stays committed
 | 
Over-receipt | 
Rejected with VALIDATION; Finance can raise the PO line instead
 | 
Duplicate request | 
Same requester, vendor and total within 7 days gives a warning and a link; it is not blocked
 | 
Retry of an MCP draft call | 
Same clientRequestId returns the original draft with ok: true and a duplicate warning
 | 
Jira call fails after SQL commit | 
Transition stays committed; the label and comment are queued for the repair job, which retries with backoff and records an audit event
 | 
Function times out (55 seconds) | 
Handlers do one SQL transaction and at most two Jira calls inline; long work is queued; the LLM call has a 20-second timeout and a fallback
 | 
LLM unavailable or over quota | 
Quote comparison returns the deterministic table with the note “explanation unavailable”
 | 
Rovo not enabled on the site | 
Panel, global page and admin page work fully; the admin page shows a notice that agent and MCP features need Rovo
 | 
Large pasted quote | 
Over 20,000 characters is rejected with the limit named; the 5 MB action data limit is never approached
 | 
Work item deleted in Jira | 
The request is marked CANCELLED with reason “work item removed” and commitment is released
 | 
Currency or period not configured | 
NOT_CONFIGURED with a pointer to the admin page
 | 
Cost center not found or ambiguous | 
VALIDATION listing up to 5 valid codes
 | 
Rate abuse | 
30 write calls per account in 10 minutes returns RATE_LIMITED

## 12. Acceptance criteria, submission requirements, open questions and risks
12.1 Acceptance criteria (golden journey, seed data from section 3)
 | 
ID | 
Given | 
When | 
Then
 | 
AC-01 | 
Setup complete; Design budget 20,000, spent 11,200, committed 4,300 | 
Maya asks the agent for 5 laptops at 1,250 each, need-by 14 days from today | 
A draft BD request exists with total 6,250; the agent states remaining 4,500, over budget by 1,750, and that Owner and Finance approval and two quotes are required
 | 
AC-02 | 
The draft above | 
Maya adds quotes of 6,250, 5,900 and 6,550 | 
Quote comparison ranks 5,900 first, flags that its 21-day delivery misses the need-by date, and recommends the 6,250 quote (14 days) while naming both
 | 
AC-03 | 
Draft with fewer than two quotes and total above 2,000 | 
Maya submits | 
Submit fails with the R5 message; state stays DRAFT
 | 
AC-04 | 
Draft meeting policy | 
Maya confirms submit | 
State is PENDING_APPROVAL; Omar’s step is open; label bd-pending-approval is on the work item; an audit event exists with source panel or rovo
 | 
AC-05 | 
Request pending | 
Maya tries to approve her own request by chat or panel | 
Refused with FORBIDDEN; no state change; audit event records the attempt
 | 
AC-06 | 
Omar’s step open | 
Omar approves | 
Finance step opens for Sana; Omar’s decision, time and comment appear in the trail
 | 
AC-07 | 
Over-budget request at Finance step | 
Sana approves without a comment | 
Refused until a comment is entered; with a comment, state is APPROVED
 | 
AC-08 | 
Request pending | 
Maya changes quantity from 5 to 6 | 
All steps reset to the first; old decisions show as superseded
 | 
AC-09 | 
Approved request | 
Priya creates a PO within tolerance | 
State is ORDERED; commitment is unchanged; PO number shown
 | 
AC-10 | 
Ordered, 5 units | 
Sana records receipts of 3 then 2 | 
State PARTIALLY_RECEIVED then RECEIVED; match result passes; spent increases by received value
 | 
AC-11 | 
Claude Code connected through the MCP endpoint, tools enabled | 
The client calls check-policy then draft-request for a 1,200 license | 
Both return ok: true; a draft exists with source mcp; no submit tool is available to the client
 | 
AC-12 | 
Same clientRequestId sent twice | 
Second draft-request call | 
Returns the first draft with a duplicate warning; only one request row exists
 | 
AC-13 | 
Rovo off on the site | 
Admin opens settings and a user opens a request | 
UI works; notice explains agent and MCP need Rovo
 | 
AC-14 | 
Budget page open | 
Any transition occurs | 
Overview numbers match the formulas in section 5 within one page refresh
 | 
AC-15 | 
Fresh site, app installed from Marketplace link | 
Admin follows the README setup and loads demo data | 
Golden journey completes in under 5 minutes of demo time
12.2 Codegeist submission checklist
 | 
Item | 
Requirement | 
Plan
 | 
Category | 
Business Teams | 
Declared on Devpost
 | 
Bonus: Best Agents | 
Uses rovo:agent with actions and skills | 
Agent, twelve actions, two skills
 | 
Bonus: Best Atlassian MCP | 
Uses rovo:mcp | 
Seven-tool server, endpoint documented, read-and-prepare design
 | 
Bonus: Marketplace | 
Listing link or review ticket | 
Listing linked to the Forge app with distribution enabled, fresh-site test install, Privacy & Security tab completed
 | 
Video | 
Public YouTube, under 5 minutes | 
Script follows AC-01 to AC-11; MCP segment shows Claude Code
 | 
Install link | 
Working link | 
Distribution link from forge install / Marketplace listing
 | 
Setup instructions | 
Clear steps | 
README: install, admin setup, demo data, enable MCP tools, enable Rovo
 | 
Forge requirement explanation | 
Why Forge is required | 
Runs inside Jira, uses Rovo agent and MCP modules, Forge SQL and LLM, no egress
 | 
Judge notes | 
Judges are admins and must turn on MCP tools | 
Two-line reminder in submission text and README top
 | 
Deadline | 
22 Dec 2026, 12:00 PM PST (23 Dec, 1:00 AM Karachi) | 
Stated for scheduling; this document does not give a plan
An entry can enter several bonus categories but wins only one. Judging is five criteria at 20 percent each: technological implementation, design, potential impact, innovation, presentation.
12.3 Assumptions to verify (spikes, not a schedule)
 | 
ID | 
Question | 
Why it matters | 
Fallback
 | 
S1 | 
Do asUser calls work from an agent action and an MCP tool on the dev site? | 
Spec uses asApp plus explicit checks; confirms nothing breaks | 
Keep asApp
 | 
S2 | 
Does an external client connect to https://mcp.atlassian.com/forge/<appId> and list the seven tools after admin enablement? | 
The MCP bonus demo depends on it | 
Demo MCP tools through a Rovo Studio custom agent
 | 
S3 | 
Does the app work as Jira-only without the Confluence connection error? | 
Known forum issue | 
Keep Jira as the only product
 | 
S4 | 
Forge SQL total storage and table limits | 
Not retrieved | 
Keep rows small; cap raw text
 | 
S5 | 
app.rovo field limits and skill Preview behavior under forge lint | 
Manifest validity | 
Agent works prompt-only
 | 
S6 | 
Is a chart component available in UI Kit or does the global page need Custom UI? | 
Dashboard design | 
Custom UI with bundled chart code
 | 
S7 | 
Forge LLM billing and quota on the dev site | 
Quote rationale | 
Deterministic fallback already specified
 | 
S8 | 
Does jira:adminPage exist with that module key and what resolver options does it have? | 
Admin settings | 
Settings as a jira:globalPage subpage
 | 
S9 | 
Does the issue panel receive the work item key in render: native? | 
Panel loads the right request | 
Read key from context
 | 
S10 | 
Can quote text be extracted from attachments? | 
P2 only | 
Paste text only
12.4 Risks
 | 
Risk | 
Impact | 
Mitigation
 | 
Rovo and MCP modules are Preview and change | 
Manifest or behavior breaks | 
Pin CLI; lint often; keep the domain layer independent of the module code
 | 
Procurement apps already exist on the Marketplace (Raley Procurement, Procuro, Checkout; install counts from search snippets, verify) | 
Judges see “another procurement app” | 
Position on agent-native intake and MCP draft with human-only approval, not forms and routing
 | 
Scope is wide for one builder | 
Unfinished core | 
P0 list in section 2 is the cut line; P1 and P2 are dropped in order without changing P0
 | 
Demo depends on live LLM and MCP | 
Video fails | 
Record in segments; deterministic fallbacks for rationale
 | 
Judges do not enable MCP tools | 
MCP bonus not seen | 
Reminder text plus a video segment that shows the enablement
Sources (pages fetched during research unless marked)

Atlassian Forge documentation: rovo:mcp module, rovo:action module, rovo:agent module, Forge LLMs API, and manifest reference (fetched).

Atlassian Forge documentation for Forge SQL, rovo:skill, jira:issuePanel, jira:globalPage, the llm module and Marketplace listing requirements (search snippets only; verify).

Atlassian Community forum reports on asUser MCP consent and the Confluence connection error (search snippets; verify).

Atlassian Marketplace listings for Raley Procurement, Procuro and Checkout, and install counts (search snippets; verify).

Codegeist 2026 Devpost rules and build-session recording and transcript (fetched earlier in this work).