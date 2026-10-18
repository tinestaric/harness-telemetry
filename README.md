# Harness telemetry

Sample setup for sending **Claude Code** and **GitHub Copilot** telemetry to **Azure Application Insights** through an OpenTelemetry Collector, collecting only what answers real questions (which plugins, skills, agents and MCP servers are used, what a repository costs) and deleting everything else before it is stored.

Companion repo for the blog post: _link coming_.

```
Claude Code ─┐                                          ┌─ Azure Workbook
             ├─ OTLP ─▶ collector ─▶ Application Insights ─┤
Copilot CLI ─┘   (bearer token)  allowlist, pseudonymize,   └─ Grafana
VS Code           in one container   delete content
```

The collector is the control point: it authenticates the clients, keeps only an allowlist of signals, replaces identity with a salted hash where the client sends it, and deletes content-bearing attributes. Application Insights never sees prompts, responses, tool inputs or emails.

## Three setups

| Folder | Clients | Collector config | Managed settings | Dashboards and queries |
|---|---|---|---|---|
| [`claude-code/`](claude-code) | Claude Code | `otel-collector-config.yaml` | `managed-settings.json` | `grafana-dashboard.json`, `workbook.json`, `queries.kql` |
| [`copilot/`](copilot) | Copilot CLI, VS Code agent harness | `otel-collector-config.yaml` | `managed-settings.json` | same |
| [`joint/`](joint) | both, one endpoint | `otel-collector-config.yaml` | `managed-settings.cc.json`, `managed-settings.ghcp.json` | same |

Each folder also has `*.extended.*` files: a larger dashboard set that is not the default on purpose (see below).

## What is collected, and what is not

- **Claude Code:** `cost.usage` and `session.count` metrics, and these events: `skill_activated`, `subagent_completed`, `plugin_loaded`, `plugin_installed`, `mcp_server_connection`, `hook_registered`, `hook_execution_complete`, `tool_result`. User email and ids are replaced by a salted hash (`user.pseudo_id`). Prompts, responses and tool inputs are deleted in the collector.
- **Copilot:** spans (agent runs, chat, tool calls, skills) and the `github.copilot.mcp.*` and `gen_ai.invoke_agent.*` metrics. Timing spans are dropped. Copilot's own `enduser.pseudo.id` is already opaque and is passed through, so restrict access to the workspace.
- **Dropped:** lines of code, commits, pull requests, tool approvals, API errors, and everything not on the allowlist.

Claude Code needs `OTEL_LOG_TOOL_DETAILS=1` to report real plugin, skill and agent names, which also sends tool inputs (MCP queries, bash commands) to the collector. That is why the collector must be yours, reached over HTTPS, and why it deletes those attributes before export.

## Quick start

1. **Application Insights.** Create a workspace-based resource and copy its connection string.
2. **Two secrets.** `openssl rand -hex 32` twice: the **ingest token** (clients send it as a bearer header) and the **salt** (stays on the collector only; rotating it breaks id continuity).
3. **Run the collector.** Locally with [`deploy/run-collector.ps1`](deploy/run-collector.ps1) (`-Config claude-code`, `copilot` or `joint`; needs `otelcol-contrib` in `bin/` and a git-ignored `deploy/.env`), or on Azure Container Apps: [`deploy/azure-deploy.md`](deploy/azure-deploy.md). Environment: `APPLICATIONINSIGHTS_CONNECTION_STRING`, `COLLECTOR_INGEST_TOKEN`, and `PSEUDONYM_SALT` (Claude Code and joint only). Note that a secrets-only change on a Container App does not create a new revision: restart it.
4. **Point the clients at it.** Use the managed-settings templates in each folder and fill in the endpoint and token. See the status table for which delivery routes were tried.
5. **Dashboards.** Import `grafana-dashboard.json` into Grafana (Azure Monitor data source, then set the `resource` variable to your Application Insights resource ID), or deploy `workbook.json` as a `microsoft.insights/workbooks` resource linked to the same resource. The queries use the classic table names (`traces`, `customMetrics`, `dependencies`), so point them at the Application Insights component, not the Log Analytics workspace.

## Dashboards

[`dashboards/`](dashboards) holds the generator, so the queries, the Grafana dashboards and the workbooks all come from one source:

```
node dashboards/build.js
```

The **core** set is deliberately small: active users, plugins loaded vs used, skills, subagents, MCP connections, MCP tool usage, tool usage by name, cost by repository, and a "no content stored" check that must read 0. Too much data and people start looking at it. Department comes from a small repository → department table ([`dashboards/repo-department.csv`](dashboards/repo-department.csv)), because identity is hashed.

![Plugins loaded vs used and skills](docs/images/dashboard-claude-code-top.jpg)
![Cost by repository, with department](docs/images/dashboard-cost-by-repo.jpg)

`dashboards/seed-demo-data.js` sends generated users and events through your own collector so you can try the dashboards before real data arrives.

## Status: what has been run

| Piece | Status |
|---|---|
| `joint/` collector | Run locally and on Azure Container Apps against Application Insights with real Claude Code and Copilot CLI sessions (token auth 401/200, hashing, content deletion checked). |
| `claude-code/` collector | Same rules as the Claude Code half of `joint/`; run on Container Apps and locally. |
| `copilot/` collector | Run locally against Application Insights with a real Copilot CLI session: token auth, skill and agent spans, credits matching the CLI's printed total, no timing spans or content attributes. |
| Managed settings | Templates. Copilot CLI 1.0.100-1 was tested with the machine-wide `managed-settings.json` in `%ProgramFiles%\GitHubCopilot\`: with no environment variables set, `enabled`, the endpoint and the bearer `headers` all came from that file and the sessions reached the collector. Claude Code was tested with user `settings.json` and `--settings`. Not tried: Claude Code's admin-console route, GitHub's account-delivered `telemetry` block, VS Code policies. |
| Core dashboards | Queries run against Application Insights through Grafana and the workbook, on real and generated data. |
| Extended dashboards | Run once; some panels depend on signals the allowlist drops and will be empty. |

## Caveats

- The ingest token is visible to every client that receives the managed settings. It keeps outsiders out, not insiders.
- Pseudonymous data is still personal data. Restrict workspace access and state the purpose (coaching, not ranking).
- Claude Code's cost is a client-side estimate. Copilot reports AI credits (1 credit = $0.01); on the runs checked they matched what the CLI printed, but neither was compared with a bill.
- Current Copilot builds did not report a repository on any signal in testing, so Copilot cost by repository or department is empty for now.
- Client versions change what is emitted and which setting controls it. Re-check after updates.

## License

MIT, see [LICENSE](LICENSE).
