# BuyDesk

A Forge app for Jira Cloud. Raise, check, route and track a purchase by talking to a Rovo agent; an external
coding agent (Claude Code, Cursor) can prepare the same request over MCP. Budget and policy checks run inside
Atlassian (Forge SQL, Forge LLM, no external egress). **Agents prepare, people decide**: no MCP tool can submit,
approve, reject, create a purchase order or record a receipt.

> **Judges / admins, two lines:** (1) Install the app, open **BuyDesk settings** (Jira admin page), finish the five
> setup steps and press **Load demo data**. (2) To use the MCP tools from an external client: Atlassian
> Administration, Apps, Sites, your site, Connected apps, BuyDesk, turn on the tools; then point your MCP client at
> `https://mcp.atlassian.com/forge/<app-id>` (the UUID after `app/` in `manifest.yml`). Rovo must be enabled on the site.

Product and technical spec: [`docs/BUYDESK_SPEC.md`](docs/BUYDESK_SPEC.md). Architecture contract:
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md). Overnight build notes and open items: [`docs/HANDOFF.md`](docs/HANDOFF.md).

## Develop

```bash
nvm use            # Node 24 (.nvmrc)
npm install
npm test           # domain, db, service and Forge-glue tests (node:test, no network)
npm run typecheck  # strict TypeScript; Forge refuses to bundle code with type errors
npm run build:manifest   # regenerate manifest.yml from src/forge/actionCatalog.ts
forge lint
```

`manifest.yml` is generated; edit `scripts/build-manifest.js` and `src/forge/actionCatalog.ts`, never the file.

Layers: `src/domain` (pure rules) -> `src/db` + `src/service` (repositories and use cases over injected ports) ->
`src/forge` (actions, MCP twins, resolver, jobs, Jira/LLM adapters) -> `src/frontend` (UI Kit apps).

## Deploy (needs your own Jira Cloud developer site)

```bash
forge login                                   # or FORGE_EMAIL / FORGE_API_TOKEN
forge deploy --non-interactive -e development
forge install --non-interactive --site <your-site>.atlassian.net --product jira -e development
```

After changing scopes, run `forge install --upgrade ...` again. Then follow the verification list in
[`docs/HANDOFF.md`](docs/HANDOFF.md) (spikes S1 to S10 from the spec).
