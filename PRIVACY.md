# BuyDesk privacy policy

Last updated: 23 December 2026

BuyDesk is a Forge app for Jira Cloud. It runs on Atlassian's infrastructure and declares no external services.

**What it stores.** Purchase requests, order lines, vendor quotes, budgets, approval decisions, comments and an
activity log, together with the Atlassian account IDs of the people involved (for example requesters and approvers).
This is stored in Forge SQL, hosted by Atlassian, for the site where the app is installed.

**How it is used.** Only to run the purchasing process: checking budget and policy, routing approvals, showing
request history and updating the related Jira work items. Quote details are sent to Forge LLM, Atlassian's hosted
AI service, to write the explanation of a quote comparison.

**Sharing.** The app does not sell this data or send it to services outside Atlassian. If a site admin turns on the
BuyDesk MCP tools, AI clients that users connect can read the BuyDesk data those users are allowed to see.

**Removal.** A site admin can uninstall BuyDesk at any time. Data hosted by Atlassian is then handled under
Atlassian's Forge data retention rules.

**Contact.** Open an issue at https://github.com/syeda-hoorain-ali/buydesk/issues
