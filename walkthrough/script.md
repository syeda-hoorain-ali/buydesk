# BuyDesk walkthrough: narration script

One line per slide of buydesk-walkthrough-draft.mp4, with its start time. These are the lines a Gemini voice would read.

**0:00 · BuyDesk walkthrough** — BuyDesk is a Forge app for Jira Cloud that runs purchase requests from ask to receipt. The rule behind it: agents prepare, people decide.  _(title card)_

**0:11 · The pieces** — Five surfaces: a Rovo agent, an MCP server for outside AI clients, an issue panel on each request, a dashboard page, and an admin settings page. Data lives in Forge SQL.  _(title card)_

**0:26 · Admin settings** — Jira admins set BuyDesk up in five steps. This site shows Setup complete, with demo mode on.  _(screen: admin_top)_

**0:34 · Admin: project and MCP** — Step one picks the Jira project and work type for requests, here PROC and Task. The MCP endpoint address for outside AI clients is shown here too.  _(screen: admin_project_mcp)_

**0:47 · Admin: currency** — Step two sets the currency and budget period. This site uses US dollars by quarter.  _(screen: admin_currency)_

**0:55 · Admin: cost centers** — Step three lists cost centers with a budget, period, owner and Finance approver. Design 20,000, Engineering 40,000, Marketing 15,000, Operations 50,000 for 2026-Q4.  _(screen: admin_cc1)_

**1:06 · Admin: cost centers** — Each cost center owner is the first approver for requests charged to it.  _(screen: admin_cc2)_

**1:14 · Admin: policy** — Step four sets the policy: Finance above 5,000, Executive above 25,000, two quotes above 2,000, three above 10,000, need-by and duplicate warnings, and Security review for software.  _(screen: admin_policy_thresholds)_

**1:26 · Admin: policy preview** — The preview tests an amount without saving anything. For 6,250 on Design it shows owner then Finance, two quotes, and an override note because it is over budget.  _(screen: admin_policy_preview)_

**1:40 · Admin: roles** — Step five names the Procurement and Finance groups, default Finance, Security and Executive approvers, the 48 hour reminder and the 2 percent match tolerance.  _(screen: admin_roles)_

**1:51 · Admin: demo mode** — Demo mode lets one person play every role. Segregation of duties checks are off and each decision is tagged demo_mode in the audit trail.  _(screen: admin_demomode)_

**2:03 · Admin: demo data** — Seed demo data loads sample requests so budgets, filters and history are not empty. Remove demo data takes them out again.  _(screen: admin_demodata)_

**2:13 · Dashboard: overview** — The BuyDesk page opens on Overview: each cost center as budget, spent, committed and remaining.  _(screen: page_overview_chart)_

**2:21 · Dashboard: overview** — Requests by state with totals: 3 approved, 8 closed, 1 draft, 2 ordered, 1 pending and 1 rejected.  _(screen: page_overview_table)_

**2:30 · Dashboard: waiting too long** — Requests waiting past the reminder threshold are listed. BD-0012, a staging database license, has waited 515 hours.  _(screen: page_overview_waiting)_

**2:39 · Dashboard: requests** — The Requests tab lists every request with its state, total, cost center, requester and where it came from.  _(screen: page_requests)_

**2:48 · Dashboard: requests** — Sixteen requests across two pages, newest first.  _(screen: page_requests_more)_

**2:53 · Dashboard: filters** — Filters narrow the list by state, cost center and source: the panel, Rovo, MCP or the system.  _(screen: page_requests_sourcefilter)_

**3:02 · Dashboard: filters** — Filtered to Rovo, the list shows the requests the agent drafted, BD-0016 and BD-0007.  _(screen: page_requests_rovo)_

**3:10 · Dashboard: approvals** — The Approvals tab shows what is waiting for you, with Approve and Reject on each row.  _(screen: page_approvals)_

**3:18 · Dashboard: confirm step** — Every decision opens a confirm box with the summary first. Nothing changes until you press Approve. I pressed Go back here.  _(screen: page_approve_modal)_

**3:29 · Issue panel** — On a request's Jira issue, the BuyDesk panel opens from the app actions menu.  _(screen: panel_open_menu)_

**3:36 · Issue panel: demo banner** — While demo mode is on, every panel shows this warning banner.  _(screen: panel16_banner)_

**3:43 · Panel: approved request** — BD-0016 is approved for 900 dollars. Its next buttons are Create PO and Cancel request. The budget box shows remaining with this request already included.  _(screen: panel16_header_budget)_

**3:55 · Panel: policy and lines** — The policy box shows each required approval and its result. Lines list item, quantity, unit price and vendor.  _(screen: panel16_policy_lines)_

**4:04 · Panel: approval trail** — The approval trail records who decided, when, and any comment. This one carries the demo mode tag.  _(screen: panel16_trail)_

**4:13 · Panel: activity** — Activity shows the last ten audit events with a source badge: Person, Rovo, MCP or System. Rovo drafted and submitted this one.  _(screen: panel16_activity)_

**4:23 · Panel: Jira comments** — BuyDesk also writes a plain Jira comment at key moments, here that BD-0016 is ready for a purchase order.  _(screen: panel16_jira_comment)_

**4:33 · Panel: draft request** — BD-0007 is a draft for 900 dollars on Design. A draft can be edited, get quotes, be submitted or be cancelled.  _(screen: panel7_header_buttons)_

**4:43 · Panel: budget before submit** — For a draft, the budget box shows what would be left after this request, 3,600, and notes it is not counted yet.  _(screen: panel7_budget_pending)_

**4:54 · Panel: lines and quotes** — One line, a stock photo plan from StockHub. No quotes yet, which is fine below 2,000.  _(screen: panel7_lines_quotes)_

**5:03 · Panel: approval steps** — No approval steps exist until the request is submitted.  _(screen: panel7_no_steps)_

**5:08 · Panel: submit confirm** — Submit shows the effect first: remaining budget after this request would be 3,600. I pressed Go back, so it stayed a draft.  _(screen: panel7_submit_modal)_

**5:19 · Panel: add quote** — Add quote takes a vendor, total, delivery days, valid-until date and terms. I closed it without saving.  _(screen: panel7_addquote)_

**5:28 · Panel: pending request** — BD-0012 waits for approval. The approver sees Approve, Reject and Request changes; the requester can also edit.  _(screen: panel12_header_approve)_

**5:37 · Panel: waiting step** — Its policy box shows the cost center owner step still waiting.  _(screen: panel12_policy_waiting)_

**5:43 · Panel: approval trail** — The trail shows step one waiting on the cost center owner. Steps open one at a time, in order.  _(screen: panel12_trail_waiting)_

**5:53 · Panel: request changes** — Request changes sends it back to the requester to edit and resubmit. Reject and Request changes both need a comment. I pressed Go back.  _(screen: panel12_request_changes)_

**6:04 · Panel: ordered request** — BD-0011, load testing for 4,000 dollars, has a purchase order. Its next step is Record receipt.  _(screen: panel11_header_receipt)_

**6:13 · Panel: ordered lines** — One line, one unit from LoadLab.  _(screen: panel11_lines_noquotes)_

**6:18 · Panel: match after order** — The match box compares ordered and received. One ordered, none received, yet it already shows Match passes with a 4,000 variance, which looks worth checking.  _(screen: panel11_trail_match)_

**6:30 · Panel: record receipt** — Record receipt picks a line and the quantity received. Partial receipts are allowed. I closed it without recording.  _(screen: panel11_receipt_dialog)_

**6:39 · Panel: closed request** — BD-0010, developer laptops for 9,500, is closed, so no actions are left.  _(screen: panel10_closed_header)_

**6:46 · Panel: two approvals** — Above 5,000, it needed the cost center owner and Finance, and both approved.  _(screen: panel10_policy_two_steps)_

**6:53 · Panel: approval trail** — The trail shows both steps in order, owner first, then Finance.  _(screen: panel10_trail)_

**6:59 · Panel: three-way match** — Five ordered, five received, no variance. The match passed, so committed money moved to spent and the request closed.  _(screen: panel10_match_passes)_

**7:09 · Rovo agent** — In Rovo chat, pick the BuyDesk agent. Its starters: I need to buy something, what is waiting for my approval, budget left for Design, and the status of BD-0007.  _(screen: rovo_agent_starters)_

**7:22 · Rovo: buy something** — The buy-something skill asks at most two questions, can preview policy, drafts the request, tells you the total, budget left and approvers, adds and compares quotes, and submits only after a clear yes.  _(title card)_

**7:38 · Rovo: review and approve** — The review-and-approve skill lists what waits for you oldest first, summarises budget, trail and risks, asks approve, reject or changes, and decides only after a clear yes. It refuses your own requests.  _(title card)_

**7:52 · Rovo: the golden journey** — Five laptops at 1,250 for Design come to 6,250, which is 1,750 over the 4,500 left. The agent says Finance must override and two quotes are needed.  _(title card)_

**8:05 · Rovo: comparing quotes** — Vendor A 6,250 in 14 days, B 5,900 in 21 days, C 6,550 in 7 days. BuyDesk ranks by total, warns on late delivery or expiring quotes, and explains its pick.  _(title card)_

**8:20 · Rovo: why the pick** — Forge LLM writes a short reason, at most 120 words. Every number in it is checked, and a fixed template is used if the check fails. Quote text is treated as untrusted.  _(title card)_

**8:34 · Rovo: actions** — The agent has twelve actions: budget, policy, draft, add line, add quote, compare, status, my approvals, submit, decide, create PO and record receipt.  _(title card)_

**8:46 · Rovo: confirm step** — Submit, approve, create PO and record receipt each need a confirm flag and a real person. The agent prepares; you press yes.  _(title card)_

**8:56 · MCP server** — Outside AI clients reach BuyDesk through the Atlassian MCP endpoint shown on the admin page.  _(title card)_

**9:04 · MCP tools** — Seven tools: budget status, check policy, draft request, add line, compare quotes, request status and my approvals. They read or draft only.  _(title card)_

**9:15 · MCP limits** — MCP can never submit or approve. Draft calls accept a client request id, so a retry returns the same draft instead of a duplicate.  _(title card)_

**9:27 · Policy rules** — Owner approval always. Finance above 5,000 or over remaining budget, with an override note. Executive above 25,000. Security for software and SaaS.  _(title card)_

**9:38 · Policy rules** — Two quotes above 2,000, three above 10,000. A past need-by date blocks; under seven days warns. Same requester, vendor and total within seven days warns as a duplicate.  _(title card)_

**9:51 · Approval chain** — Steps run in order: owner, Security, Finance, Executive, one at a time. If an approver would approve their own request, the step escalates.  _(title card)_

**10:02 · Request states** — Draft, pending approval, approved, ordered, partly received, received, closed. Also changes requested, rejected, cancelled and withdrawn. A material edit resets approvals.  _(title card)_

**10:12 · Three-way match** — PO total within 2 percent of the approved total, received quantity equal to ordered, and value variance inside tolerance. Otherwise Finance accepts the variance or an adjustment is recorded.  _(title card)_

**10:26 · Background jobs** — A daily job comments on approvals waiting over 48 hours, at most once per step. An hourly repair job retries failed Jira labels and comments. A frequent job runs migrations.  _(title card)_

**10:40 · Audit trail** — Every state change, decision and write is stored as an append-only audit event with actor and source. Finance and admins can export it as CSV.  _(title card)_

**10:52 · Segregation of duties** — With demo mode off, the person who approves cannot create the PO, and the person who creates the PO cannot record the receipt. Approvers can be reassigned.  _(title card)_

**11:05 · That is BuyDesk** — Ask in Rovo or MCP, check budget and policy, compare quotes, approve in order, order, receive, match and close, with every step on the record.  _(title card)_
