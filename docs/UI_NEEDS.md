# UI needs from the service/resolver layer

The UI (`src/frontend/**`) calls `invoke('<serviceMethod>', payload)` and expects `{ok:true,data}` or `{ok:false,error:{code,message}}`.
The architecture contract names methods but not response shapes, so these are the shapes the UI reads. Missing optional fields
render empty states (see `src/frontend/shared/normalize.js`). All money is DECIMAL in the install currency; add `currency` (ISO code) to each response.

## 1. getRequestStatus (panel) — needs `issueKey`
- **Payload:** the panel only knows the Jira issue key, so it sends `{issueKey}` (not `requestNo`). Please accept `issueKey` OR `requestNo`.
  Unknown / non-BuyDesk issue -> `NOT_FOUND` (the panel shows "Not a BuyDesk request").
- **data:**
  ```
  { currency,
    request: { requestNo, issueKey, title, state, total, needBy, justification, costCenter, version,
               selectedQuoteId, requester:{accountId, displayName},
               lines:[{lineNo, description, quantity, unitPrice, lineTotal, vendor, ordered?, received?}],
               quotes:[{id, vendor, total, deliveryDays, validUntil, terms}] },
    budget: { budget, spent, committed, remaining, after, overBudget, amountOver },
    policy: { steps:[{role, label?, status:'done'|'open'|'pending'|'blocked'}], unmet:[{message}], warnings:[{message}] },
    approvals: [{step, role, roleLabel?, status:'open'|'done'|'rejected'|'changes_requested'|'pending', decidedAt, comment, approver:{accountId, displayName}}],
    match: {ordered, received, variance, flags:[{message}]} | null,
    activity: [{at, source:'panel'|'rovo'|'mcp'|'system', actor|actorName, summary}],   // newest first, up to 10
    viewer: { accountId, isRequester, isOpenStepApprover, isProcurement, isFinance, isAdmin } }
  ```
- `viewer` is needed because group membership and cost-center Finance accounts are server knowledge. Without it the UI falls back to
  `whoAmI` + request/approval account ids and shows no Procurement/Finance buttons (server still re-checks every click).

## 2. Other methods and payloads the UI sends
| Method | Payload sent | Data read |
|---|---|---|
| `whoAmI` | `{}` | `{accountId, isAdmin}` |
| `submitRequest` | `{requestNo, confirm:true, selectedQuoteId?}` (also used for Resubmit) | - |
| `decideRequest` | `{requestNo, decision:'approve'\|'reject'\|'request_changes', comment, confirm:true}` | - |
| `createPurchaseOrder` | `{requestNo, confirm:true}` | - |
| `recordReceipt` | `{requestNo, lineNo, quantity}` | - |
| `acceptVariance` | `{requestNo, comment}` (comment required in the UI) | - |
| `cancelRequest` | `{requestNo, confirm:true}` | - |
| `selectQuote` | `{requestNo, quoteId, confirm:true}` | - |
| `addQuote` | `{requestNo, vendor, total, deliveryDays, validUntil?, terms?, rawText?}` | - |
| `compareQuotes` | `{requestNo}` | `{ranked:[{rank, vendor, total, deliveryDays, warnings:[{message}\|string]}], rationale}` |
| `updateRequest` | `{requestNo, expectedVersion, fields:{title, needBy, justification, lines:[{lineNo, quantity, unitPrice, vendor}]}}` | - |

`updateRequest.fields.lines` (per-line quantity/unit price/vendor edits) is assumed supported; the contract only lists `addRequestLine`/`removeLine` separately.
The panel does not yet expose add/remove line buttons (only edit of existing lines).

## 3. Global page
- `getDashboard {}` -> `{currency, costCenters:[{code,name,budget,spent,committed,remaining}], byState:[{state,count,total}], waitingLong:[{requestNo,issueKey,title,approverName,hoursWaiting}]}`
- `listRequests {filters:{state,costCenter,requester,source,from,to}}` -> `{currency, requests:[{requestNo,issueKey,title,state,total,costCenter,requester:{displayName},createdAt,source}]}`
  (`requester` is the requester's Jira accountId, picked with a UserPicker; `from`/`to` are `YYYY-MM-DD`; `source` is the source of the creating event.)
- `listMyApprovals {}` -> `{currency, approvals:[{requestNo,issueKey,title,requester:{displayName},total,since,overBudget,amountOver,remainingAfter}]}`

## 4. Admin page
- `getSetupStatus {}` -> `{steps:{project,currency,costCenters,policy,roles}: boolean, complete}`
- `getSettings {}` -> `{mcpEndpoint, rovoEnabled, settings:{
    project:{projectKey, workType},
    currency:{code, periodType:'quarter'|'month', firstPeriod:'YYYY-MM-DD'},
    costCenters:[{code,name,ownerAccountId,financeAccountId,groups:[],budget}],        // budget = amount per period (decimal)
    policy:{financeAbove, executiveAbove, securityCategories:[], twoQuotesAbove, threeQuotesAbove, needByWarnDays, duplicateWindowDays}, // decimals, not minor units
    roles:{procurementGroup, financeGroup, defaultFinanceAccountId, securityAccountId, executiveAccountId, reminderHours, matchTolerancePct}}}`
  `rovoEnabled:false` shows the Rovo-off notice (omit it to hide the notice). `mcpEndpoint` is the URL shown in the info box.
- `saveSettings {step:'project'|'currency'|'costCenters'|'policy'|'roles', payload}` where payload mirrors the matching `settings` key
  (for `costCenters` it is `{costCenters:[...]}`; `policy` and `roles` are the objects above; `project`/`currency` as above).
- `checkPolicy {costCenter, totalAmount, category?, quoteCount:0}` -> `{steps:[string\|{role,label}], quotesRequired, overrideNoteRequired, violations:[{message}], warnings:[{message}]}`
- `seedDemoData {}`, `removeDemoData {}` (no payload).

## 5. Gaps / follow-ups
- Spec 9.1 lists "Close" under RECEIVED; the contract has no close method (the state machine closes automatically on a passing match), so the UI renders only **Accept variance**.
- Cost center budget is one amount per period, not per-period overrides. If per-period budgets are needed, extend the cost-center payload.
- The manifest must point `jira:issuePanel`, `jira:globalPage`, `jira:adminPage` `resource.path` at `src/frontend/panel/index.jsx`, `src/frontend/page/index.jsx`, `src/frontend/admin/index.jsx`
  and give them a `resolver`; the template hello-world UI (and its `getText` resolver) has been removed. Chart components (`StackBarChart`) require a recent `@forge/react`.
- The panel is hidden by label only if the manifest uses a `displayConditions` / JQL-style condition; otherwise it renders the "Not a BuyDesk request" empty state.
