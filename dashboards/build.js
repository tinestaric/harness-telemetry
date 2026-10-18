// Generates, for claude-code, copilot and joint:  <folder>/queries.kql, grafana-dashboard.json and workbook.json (core), plus *.extended.* (full set)
// Run:  node dashboards/build.js        (edit repo-department.csv or the panels below, then re-run)
// The outputs are GENERATED. Edit this file, not the outputs.
//
// Placeholders used in the panel queries:
//   {{TIME}}  -> `timestamp > ago(30d)` in queries.kql, `$__timeFilter(timestamp)` in Grafana
//   {{DEPT}}  -> repo -> department lookup. Needs a column `repo_n` (NormRepo output), adds `department`.
// A query that calls NormRepo( gets the NormRepo/DeptMap lets prepended, so every query runs on its own.
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");

// ---------------------------------------------------------------- repo -> department
const csvLines = fs.readFileSync(path.join(__dirname, "repo-department.csv"), "utf8")
  .split(/\r?\n/).map(s => s.trim()).filter(s => s && !s.startsWith("#")).slice(1); // slice(1): header
const deptRows = csvLines.map(l => {
  const i = l.indexOf(",");
  return [l.slice(0, i).trim().toLowerCase(), l.slice(i + 1).trim()];
});
const PRELUDE = [
  "let NormRepo = (r:string) {",
  "    let s = replace_string(trim_end(@\"\\.git\", tolower(url_decode(r))), \"/_git/\", \"/\");",
  "    let p = split(s, \"/\");",
  "    iff(array_length(p) < 2, s, strcat(tostring(p[array_length(p) - 2]), \"/\", tostring(p[array_length(p) - 1])))",
  "};",
  "let DeptMap = datatable(key:string, dname:string) [" + deptRows.map(([k, d]) => `${JSON.stringify(k)}, ${JSON.stringify(d)}`).join(", ") + "];",
].join("\n");
const DEPT = [
  "| extend proj = tostring(split(repo_n, \"/\")[0])",
  "| lookup kind=leftouter (DeptMap | project repo_n = key, dept_repo = dname) on repo_n",
  "| lookup kind=leftouter (DeptMap | project proj = key, dept_proj = dname) on proj",
  "| extend department = case(isempty(repo_n), \"(no repo reported)\", isnotempty(dept_repo), dept_repo, isnotempty(dept_proj), dept_proj, \"(unmapped)\")",
  "| project-away proj, dept_repo, dept_proj",
].join("\n");

function expand(q, mode) {
  let out = q.trim().replace("{{DEPT}}", DEPT);
  out = out.split("{{TIME}}").join(mode === "grafana" ? "$__timeFilter(timestamp)" : mode === "workbook" ? "true" : "timestamp > ago(30d)");
  if (out.includes("NormRepo(")) out = PRELUDE + "\n" + out;
  return out;
}

// ---------------------------------------------------------------- shared KQL fragments
const leak = keys => keys.map(k => `isnotempty(tostring(customDimensions["${k}"]))`).join("\n   or ");
const CC_LEAK = leak(["prompt", "prompt_text", "user_prompt", "response", "tool_input", "tool_parameters", "user.email", "user.id", "user.account_uuid", "user.account_id"]);
const GH_LEAK = leak(["gen_ai.input.messages", "gen_ai.output.messages", "gen_ai.system_instructions", "gen_ai.tool.call.arguments", "gen_ai.tool.call.result", "gen_ai.tool.definitions", "github.copilot.tool.parameters.command", "github.copilot.skill.content", "copilot_chat.user_request", "copilot_chat.reasoning_content", "copilot_chat.hook_input", "copilot_chat.hook_command"]);

const CC_USER = `tostring(customDimensions["user.pseudo_id"])`;
const CC_REPO = `tostring(customDimensions["vcs.repository.url.full"])`;
const ccEvent = e => `traces\n| where {{TIME}} and message == "claude_code.${e}"`;
const ccMetric = m => `customMetrics\n| where {{TIME}} and name == "claude_code.${m}"`;

const GH_USER = `tostring(customDimensions["enduser.pseudo.id"])`;
const GH_CONV = `tostring(customDimensions["gen_ai.conversation.id"])`;
const GH_CREDITS = `toreal(customDimensions["github.copilot.nano_aiu"]) / 1000000000`;
const ghSpan = prefix => `dependencies\n| where {{TIME}} and cloud_RoleName == "github-copilot" and name startswith "${prefix}"`;
const GH_INVOKE = ghSpan("invoke_agent");
const GH_CHAT = ghSpan("chat ");
const GH_TOOL = ghSpan("execute_tool");

// ---------------------------------------------------------------- panel helpers
// t: stat | ts (time series) | table | bar
const stat = (title, q, desc, extra = {}) => ({ t: "stat", title, q, desc, w: 6, h: 4, ...extra });
const ts = (title, q, desc, extra = {}) => ({ t: "ts", title, q, desc, w: 12, h: 8, ...extra });
const table = (title, q, desc, extra = {}) => ({ t: "table", title, q, desc, w: 12, h: 9, ...extra });
const bar = (title, q, desc, extra = {}) => ({ t: "bar", title, q, desc, w: 12, h: 9, ...extra });
const row = (title, panels, collapsed = false) => ({ t: "row", title, panels, collapsed });

// ---------------------------------------------------------------- Claude Code panels
function ccRows() {
  return [
    row("Claude Code: overview", [
      stat("Active users (pseudonymous)", `${ccMetric("session.count")}\n| summarize users = dcount(${CC_USER})`, "Distinct user.pseudo_id with a session in the period."),
      stat("Sessions", `${ccMetric("session.count")}\n| summarize sessions = sum(value)`),
      stat("Cost, USD (client-side estimate)", `${ccMetric("cost.usage")}\n| summarize cost_usd = round(sum(value), 2)`, "Claude Code computes cost client-side from token counts and list prices. Not checked against billing.", { unit: "currencyUSD" }),
      stat("Repositories with activity", `${ccMetric("cost.usage")}\n| summarize repos = dcount(${CC_REPO})`),
      ts("Sessions and active users per day", `${ccMetric("session.count")}\n| summarize sessions = sum(value), users = dcount(${CC_USER}) by timestamp = bin(timestamp, 1d)\n| order by timestamp asc`, "", { fmt: "time_series" }),
      ts("Weekly active users", `${ccMetric("session.count")}\n| summarize users = dcount(${CC_USER}) by timestamp = startofweek(timestamp)\n| order by timestamp asc`, "", { fmt: "time_series" }),
    ]),
    row("Claude Code: cost", [
      ts("Cost per day by model (USD, estimate)", `${ccMetric("cost.usage")}\n| summarize cost_usd = sum(value) by timestamp = bin(timestamp, 1d), model = tostring(customDimensions["model"])\n| order by timestamp asc`, "", { fmt: "time_series", unit: "currencyUSD" }),
      bar("Cost by department (USD, estimate)", `${ccMetric("cost.usage")}\n| summarize cost_usd = sum(value) by repo = ${CC_REPO}\n| extend repo_n = NormRepo(repo)\n{{DEPT}}\n| summarize cost_usd = round(sum(cost_usd), 2) by department\n| order by cost_usd desc`, "Department comes from the repo -> department table (dashboards/repo-department.csv). '(unmapped)' = repo not in the table; '(no repo reported)' = session outside a git repo."),
      table("Cost by repository (USD, estimate)", `${ccMetric("cost.usage")}\n| summarize cost_usd = sum(value) by repo = ${CC_REPO}\n| extend repo_n = NormRepo(repo)\n{{DEPT}}\n| summarize cost_usd = round(sum(cost_usd), 2) by repo_n, department\n| order by cost_usd desc`, "Repo key is normalized to project/repo (lower-case, URL-decoded) so it matches Copilot's form."),
      table("Cost by model, effort and query source", `${ccMetric("cost.usage")}\n| summarize cost_usd = round(sum(value), 2) by model = tostring(customDimensions["model"]), effort = tostring(customDimensions["effort"]), query_source = tostring(customDimensions["query_source"])\n| order by cost_usd desc`),
      table("Cost by agent", `${ccMetric("cost.usage")}\n| summarize cost_usd = round(sum(value), 2) by agent = iff(isempty(tostring(customDimensions["agent.name"])), "(main session)", tostring(customDimensions["agent.name"]))\n| order by cost_usd desc`),
      table("Top 20 sessions by cost (runaway detection)", `${ccMetric("cost.usage")}\n| summarize cost_usd = round(sum(value), 2) by session = tostring(customDimensions["session.id"]), repo = ${CC_REPO}\n| top 20 by cost_usd desc`),
    ]),
    row("Claude Code: skills, agents, plugins", [
      table("Skill usage", `${ccEvent("skill_activated")}\n| summarize uses = count(), users = dcount(${CC_USER}), repos = dcount(${CC_REPO}), last_used = max(timestamp) by skill = tostring(customDimensions["skill.name"]), src = tostring(customDimensions["skill.source"]), plugin = tostring(customDimensions["plugin.name"])\n| order by uses desc`, "Names are only real with OTEL_LOG_TOOL_DETAILS=1; otherwise third-party skills show as custom_skill."),
      table("Skill uses by department", `${ccEvent("skill_activated")}\n| summarize uses = count() by skill = tostring(customDimensions["skill.name"]), repo = ${CC_REPO}\n| extend repo_n = NormRepo(repo)\n{{DEPT}}\n| summarize uses = sum(uses) by department, skill\n| order by uses desc`),
      table("Skill trigger: model-chosen vs user-invoked", `${ccEvent("skill_activated")}\n| summarize uses = count() by skill = tostring(customDimensions["skill.name"]), trigger = tostring(customDimensions["invocation_trigger"])\n| evaluate pivot(trigger, sum(uses))`, "A skill that is only ever user-invoked probably has a description the model does not match on."),
      table("Agent usage and efficiency", `${ccEvent("subagent_completed")}\n| summarize runs = count(), users = dcount(${CC_USER}), avg_tokens = round(avg(toreal(customDimensions["total_tokens"])), 0), avg_tool_uses = round(avg(toreal(customDimensions["total_tool_uses"])), 1), avg_sec = round(avg(toreal(customDimensions["duration_ms"])) / 1000, 1) by agent = tostring(customDimensions["agent_type"]), src = tostring(customDimensions["agent.source"])\n| order by runs desc`),
      table("Plugins: loaded vs used", `let loaded = traces\n| where {{TIME}} and message == "claude_code.plugin_loaded"\n| summarize loaded_users = dcount(${CC_USER}), loaded_sessions = dcount(tostring(customDimensions["session.id"])) by plugin = tostring(customDimensions["plugin.name"]);\nlet used = traces\n| where {{TIME}} and message == "claude_code.skill_activated" and tostring(customDimensions["skill.source"]) == "plugin"\n| summarize skill_uses = count(), active_users = dcount(${CC_USER}) by plugin = tostring(customDimensions["plugin.name"]);\nloaded\n| join kind=leftouter used on plugin\n| project plugin, loaded_users, loaded_sessions, skill_uses = coalesce(skill_uses, 0), active_users = coalesce(active_users, 0)\n| order by skill_uses asc`, "Plugins at the top are loaded in many sessions but their skills are barely used. Only skill use is counted, not agent use."),
      ts("Plugin installs per day", `${ccEvent("plugin_installed")}\n| summarize installs = count() by timestamp = bin(timestamp, 1d), plugin = tostring(customDimensions["plugin.name"])\n| order by timestamp asc`, "plugin_installed has not been exercised in the tests yet.", { fmt: "time_series" }),
    ]),
    row("Claude Code: tools, MCP, hooks", [
      table("Tool results: volume, failures, duration", `${ccEvent("tool_result")}\n| summarize runs = count(), failures = countif(tostring(customDimensions["success"]) == "false"), avg_ms = round(avg(toreal(customDimensions["duration_ms"])), 0) by tool = tostring(customDimensions["tool_name"])\n| extend fail_pct = round(100.0 * failures / runs, 1)\n| order by runs desc`),
      table("MCP tool usage", `${ccEvent("tool_result")} and tostring(customDimensions["tool_name"]) == "mcp_tool"\n| summarize calls = count(), failures = countif(tostring(customDimensions["success"]) == "false"), users = dcount(${CC_USER}) by server = tostring(customDimensions["mcp.server"]), mcp_tool = tostring(customDimensions["mcp.tool"])\n| order by calls desc`, "mcp.server / mcp.tool are lifted out of tool_parameters by the collector before the content is deleted."),
      table("MCP server connections", `${ccEvent("mcp_server_connection")}\n| summarize attempts = count(), failed = countif(tostring(customDimensions["status"]) == "failed") by server = tostring(customDimensions["server_name"]), plugin = tostring(customDimensions["plugin.name"])\n| extend failed_pct = round(100.0 * failed / attempts, 1)\n| order by failed desc`, "Failed connections are invisible to users otherwise."),
      table("Hooks executed", `${ccEvent("hook_execution_complete")}\n| summarize runs = count(), blocking = sum(toint(customDimensions["num_blocking"])), non_blocking_errors = sum(toint(customDimensions["num_non_blocking_error"])), avg_ms = round(avg(toreal(customDimensions["total_duration_ms"])), 0) by hook_event = tostring(customDimensions["hook_event"]), hook = tostring(customDimensions["hook_name"]), plugin = tostring(customDimensions["plugin.name"])\n| order by runs desc`),
      table("Hooks registered", `${ccEvent("hook_registered")}\n| summarize registrations = count() by hook_event = tostring(customDimensions["hook_event"]), hook_source = tostring(customDimensions["hook_source"]), plugin = tostring(customDimensions["plugin.name"])\n| order by registrations desc`),
    ]),
    row("Claude Code: rollout hygiene", [
      table("Client version drift", `${ccMetric("session.count")}\n| summarize sessions = sum(value), users = dcount(${CC_USER}) by version = tostring(customDimensions["app.version"])\n| order by version desc`),
      stat("Privacy check: content or identity rows (must be 0)", `union traces, customMetrics\n| where {{TIME}}\n| where ${CC_LEAK}\n| summarize leaked_rows = count()`, "Prompt/response/tool content keys and raw identity keys (user.email, user.id, ...). Anything above 0 means the collector let something through.", { redAbove: 0 }),
    ]),
    row("Claude Code: per person (restricted, pseudonymous ids)", [
      table("Plugin loaded but never used, per person", `let loaded = traces\n| where {{TIME}} and message == "claude_code.plugin_loaded"\n| summarize loaded_sessions = dcount(tostring(customDimensions["session.id"])) by person = ${CC_USER}, plugin = tostring(customDimensions["plugin.name"]);\nlet used = traces\n| where {{TIME}} and message == "claude_code.skill_activated" and tostring(customDimensions["skill.source"]) == "plugin"\n| summarize skill_uses = count() by person = ${CC_USER}, plugin = tostring(customDimensions["plugin.name"]);\nloaded\n| join kind=leftouter used on person, plugin\n| project person, plugin, loaded_sessions, skill_uses = coalesce(skill_uses, 0)\n| where skill_uses == 0\n| order by loaded_sessions desc`, "For coaching conversations with the named reviewers only. Not a ranking.", { w: 24 }),
    ], true),
  ];
}

// ---------------------------------------------------------------- Copilot panels
// metricPanels: panels that need GHCP metrics. Only a collector that keeps all Copilot metrics can feed these panels; joint/ keeps
// github.copilot.mcp.* and gen_ai.invoke_agent.* only.
function ghcpRows({ allMetrics }) {
  const rows = [
    row("Copilot: overview", [
      stat("Active users (pseudonymous)", `${GH_INVOKE}\n| summarize users = dcount(${GH_USER})`, "Distinct enduser.pseudo.id on invoke_agent spans. Same id on CLI and VS Code; not comparable with Claude Code ids."),
      stat("Conversations", `${GH_INVOKE}\n| summarize conversations = dcount(${GH_CONV})`),
      stat("AI credits (1 credit = $0.01)", `${GH_INVOKE}\n| summarize credits = round(sum(${GH_CREDITS}), 2)`, "nano_aiu / 10^9, summed on invoke_agent spans only (chat spans carry the same total; never add both). Matched the CLI's printed credits; not checked against billing."),
      stat("Cost, USD (estimate)", `${GH_INVOKE}\n| summarize usd_est = round(sum(${GH_CREDITS}) * 0.01, 2)`, "Credits x $0.01 per billing docs.", { unit: "currencyUSD" }),
      ts("Active users and conversations per day", `${GH_INVOKE}\n| summarize users = dcount(${GH_USER}), conversations = dcount(${GH_CONV}) by timestamp = bin(timestamp, 1d)\n| order by timestamp asc`, "", { fmt: "time_series" }),
      ts("AI credits per day by model", `${GH_CHAT}\n| summarize credits = sum(${GH_CREDITS}) by timestamp = bin(timestamp, 1d), model = tostring(customDimensions["gen_ai.response.model"])\n| order by timestamp asc`, "Cost by model comes from chat spans (invoke_agent spans have no model). VS Code 'Auto' routes across several models.", { fmt: "time_series" }),
    ]),
    row("Copilot: cost", [
      bar("AI credits by department", `${GH_INVOKE}\n| summarize credits = sum(${GH_CREDITS}) by repo = tostring(customDimensions["github.copilot.git.repository"])\n| extend repo_n = NormRepo(repo)\n{{DEPT}}\n| summarize credits = round(sum(credits), 2) by department\n| order by credits desc`, "Needs github.copilot.git.repository, which current builds mostly do NOT send (see the coverage tile). '(no repo reported)' is expected to be large."),
      stat("Credits with a repo reported, %", `${GH_INVOKE}\n| extend c = ${GH_CREDITS}, repo = tostring(customDimensions["github.copilot.git.repository"])\n| summarize total = sum(c), with_repo = sumif(c, isnotempty(repo))\n| project pct_with_repo = round(100.0 * with_repo / total, 1)`, "Seen on CLI 1.0.91 and the legacy copilot-chat path only; absent on CLI 1.0.94 / 1.0.100 and the VS Code Agent Host in the tests.", { unit: "percent" }),
      table("AI credits by repository", `${GH_INVOKE}\n| summarize credits = sum(${GH_CREDITS}) by repo = tostring(customDimensions["github.copilot.git.repository"])\n| extend repo_n = NormRepo(repo)\n{{DEPT}}\n| summarize credits = round(sum(credits), 2) by repo_n, department\n| order by credits desc`),
      table("AI credits by model and effort", `${GH_CHAT}\n| summarize credits = round(sum(${GH_CREDITS}), 2), calls = count() by model = tostring(customDimensions["gen_ai.response.model"]), effort = tostring(customDimensions["gen_ai.request.reasoning.level"])\n| order by credits desc`, "Effort is reported by the CLI only."),
      table("Top 20 conversations by credits (runaway detection)", `${GH_INVOKE}\n| summarize credits = round(sum(${GH_CREDITS}), 2), agent_runs = count() by conversation = ${GH_CONV}\n| top 20 by credits desc`, "Main agent and subagents are separate invoke_agent spans; their sum is the conversation total."),
      table("Cache hit ratio by model", `${GH_CHAT}\n| summarize cache_read = sum(toreal(customDimensions["gen_ai.usage.cache_read.input_tokens"])), input = sum(toreal(customDimensions["gen_ai.usage.input_tokens"])) by model = tostring(customDimensions["gen_ai.response.model"])\n| extend cache_hit_pct = round(100.0 * cache_read / input, 1)\n| order by input desc`, "Assumes input_tokens INCLUDES cached tokens (matches what the CLI prints). Not verified."),
    ]),
    row("Copilot: skills, agents, tools", [
      table("Skill usage", `let people = ${GH_INVOKE}\n| summarize person = any(${GH_USER}) by conversation = ${GH_CONV};\n${GH_TOOL.replace('startswith "execute_tool"', 'startswith "execute_tool skill"')}\n| extend conversation = ${GH_CONV}, skill = tostring(coalesce(customDimensions["gen_ai.skill.name"], customDimensions["github.copilot.tool.parameters.skill_name"]))\n| join kind=leftouter people on conversation\n| summarize uses = count(), users = dcount(person) by skill\n| order by uses desc`, "The skill span has no user id, so users come from the conversation's invoke_agent span. The plugin name is not on any signal."),
      table("Agent usage and efficiency", `${GH_INVOKE}\n| extend agent = tostring(customDimensions["gen_ai.agent.name"])\n| summarize runs = count(), users = dcount(${GH_USER}), avg_tokens = round(avg(toreal(customDimensions["gen_ai.usage.input_tokens"])) + avg(toreal(customDimensions["gen_ai.usage.output_tokens"])), 0), avg_sec = round(avg(duration) / 1000, 1), credits = round(sum(${GH_CREDITS}), 2) by agent_short = iff(agent == "", "(main session)", tostring(split(agent, ":")[-1])), agent_type = tostring(customDimensions["github.copilot.agent.type"])\n| order by runs desc`, "The CLI names plugin agents '<plugin>:<agent>', VS Code uses the bare name; agent_short strips the prefix."),
      table("Tool calls: volume, errors, duration", `${GH_TOOL}\n| summarize calls = count(), errors = countif(isnotempty(tostring(customDimensions["error.type"]))), avg_ms = round(avg(duration), 0) by tool = tostring(customDimensions["gen_ai.tool.name"])\n| extend error_pct = round(100.0 * errors / calls, 1)\n| order by calls desc`, "Tool names only; arguments are deleted in the collector."),
      table("Permission prompts (VS Code)", `${ghSpan("permission")}\n| summarize prompts = count() by permission_kind = tostring(customDimensions["github.copilot.permission.kind"]), result = tostring(customDimensions["github.copilot.permission.result"])\n| order by prompts desc`, "permission spans were seen in VS Code runs; the CLI tests used allow-all. A reject signal is not confirmed."),
    ]),
    row("Copilot: health and hygiene", [
      table("Errors by span type", `dependencies\n| where {{TIME}} and cloud_RoleName in ("github-copilot", "copilot-chat") and isnotempty(tostring(customDimensions["error.type"]))\n| summarize errors = count() by span = tostring(split(name, " ")[0]), error = tostring(customDimensions["error.type"])\n| order by errors desc`),
      ts("MCP server connections per day by outcome", `customMetrics\n| where {{TIME}} and name == "github.copilot.mcp.server.connection.count"\n| summarize attempts = sum(value) by timestamp = bin(timestamp, 1d), outcome = tostring(customDimensions["outcome"])\n| order by timestamp asc`, "Aggregate only. Per-server detail is on the mcp.server.lifecycle span events with hashed names; those are not queried here because their layout after the Azure export has not been checked.", { fmt: "time_series" }),
      table("Client version drift", `union dependencies, customMetrics\n| where {{TIME}} and cloud_RoleName in ("github-copilot", "copilot-chat")\n| summarize signals = count() by surface = cloud_RoleName, version = tostring(coalesce(customDimensions["service.version"], customDimensions["service_version"], application_Version))\n| order by signals desc`, "UNCHECKED: where service.version lands after the Azure export (customDimensions or application_Version)."),
      stat("Privacy check: content rows (must be 0)", `union dependencies, traces, customMetrics\n| where {{TIME}} and cloud_RoleName in ("github-copilot", "copilot-chat")\n| where ${GH_LEAK}\n| summarize leaked_rows = count()`, "Anything above 0 means a content-bearing attribute got through the collector.", { redAbove: 0 }),
    ]),
  ];
  if (allMetrics) {
    rows.push(row("Copilot: metric-based panels (need the full metrics pipeline)", [
      ts("Lines of code added and removed per day", `customMetrics\n| where {{TIME}} and name in ("github.copilot.code.lines_added", "github.copilot.code.lines_removed")\n| summarize lines = sum(value) by timestamp = bin(timestamp, 1d), name\n| order by timestamp asc`, "Output metric. Not for comparing people. Dropped by the JOINT collector.", { fmt: "time_series" }),
      table("Tool call failures (metric)", `customMetrics\n| where {{TIME}} and name == "github.copilot.tool.call.count" and tostring(customDimensions["success"]) == "false"\n| summarize failures = sum(value) by tool = tostring(customDimensions["gen_ai.tool.name"])\n| order by failures desc`, "Dropped by the JOINT collector; use the span-based tool table there."),
    ]));
  }
  return rows;
}

// ---------------------------------------------------------------- cross-tool panels (joint)
const USD_PER_CREDIT = "let usd_per_credit = 0.01;";
const ccCostBy = by => `(customMetrics\n| where {{TIME}} and name == "claude_code.cost.usage"\n| summarize cost_usd = sum(value) by ${by.cc}\n| extend tool = "Claude Code")`;
const ghCostBy = (span, by) => `(dependencies\n| where {{TIME}} and cloud_RoleName == "github-copilot" and name startswith "${span}"\n| summarize cost_usd = sum(${GH_CREDITS}) * usd_per_credit by ${by.gh}\n| extend tool = "Copilot")`;
function bothRows() {
  return [
    row("Both tools: side by side", [
      stat("Claude Code active users", `${ccMetric("session.count")}\n| summarize users = dcount(${CC_USER})`, "Claude Code and Copilot ids are different id spaces for the same person, so the two numbers cannot be added or de-duplicated."),
      stat("Copilot active users", `${GH_INVOKE}\n| summarize users = dcount(${GH_USER})`, "See the note on the left: do not add these two."),
      stat("Claude Code cost, USD (estimate)", `${ccMetric("cost.usage")}\n| summarize cost_usd = round(sum(value), 2)`, "Client-side estimate.", { unit: "currencyUSD" }),
      stat("Copilot cost, USD (estimate)", `${GH_INVOKE}\n| summarize usd_est = round(sum(${GH_CREDITS}) * 0.01, 2)`, "AI credits x $0.01.", { unit: "currencyUSD" }),
      ts("Active users per day by tool", `union\n(customMetrics\n| where {{TIME}} and name == "claude_code.session.count"\n| summarize users = dcount(${CC_USER}) by timestamp = bin(timestamp, 1d), tool = "Claude Code"),\n(${GH_INVOKE}\n| summarize users = dcount(${GH_USER}) by timestamp = bin(timestamp, 1d), tool = "Copilot")\n| order by timestamp asc`, "Per tool; the two series are not additive.", { fmt: "time_series" }),
      ts("Cost per day by tool (USD, estimate)", `${USD_PER_CREDIT}\nunion\n${ccCostBy({ cc: "timestamp = bin(timestamp, 1d)" })},\n${ghCostBy("invoke_agent", { gh: "timestamp = bin(timestamp, 1d)" })}\n| order by timestamp asc`, "Both figures are estimates computed differently (client-side token pricing vs AI credits).", { fmt: "time_series", unit: "currencyUSD" }),
      bar("Cost by department, both tools (USD, estimate)", `${USD_PER_CREDIT}\nunion\n${ccCostBy({ cc: `repo = ${CC_REPO}` })},\n${ghCostBy("invoke_agent", { gh: `repo = tostring(customDimensions["github.copilot.git.repository"])` })}\n| extend repo_n = NormRepo(repo)\n{{DEPT}}\n| summarize cost_usd = round(sum(cost_usd), 2) by department, tool\n| order by cost_usd desc`, "Repo key is normalized for both tools. Current Copilot builds mostly report no repo, so their cost lands in '(no repo reported)'.", { w: 12 }),
      table("Cost by model, both tools (USD, estimate)", `${USD_PER_CREDIT}\nunion\n${ccCostBy({ cc: `model = tostring(customDimensions["model"])` })},\n${ghCostBy("chat ", { gh: `model = tostring(customDimensions["gen_ai.response.model"])` })}\n| summarize cost_usd = round(sum(cost_usd), 2) by tool, model\n| order by cost_usd desc`, "Copilot models are cross-vendor (Claude, GPT)."),
    ]),
  ];
}
const bothPrivacy = row("Both tools: privacy check", [
  stat("Privacy check: content or identity rows (must be 0)", `union traces, customMetrics, dependencies\n| where {{TIME}}\n| where ${CC_LEAK}\n   or ${GH_LEAK}\n| summarize leaked_rows = count()`, "Covers the Claude Code and Copilot content keys plus raw identity keys.", { redAbove: 0 }),
]);

// ---------------------------------------------------------------- variants
const stripPrivacy = rows => rows.map(r => ({ ...r, panels: r.panels.filter(p => !p.title.startsWith("Privacy check")) }));

// ---------------------------------------------------------------- core (minimal) dashboards
// What the R&D proposal email commits to: plugins, skills, subagents, MCP, tool usage by name, cost per repo
// (temporary), anonymized user counts, and the "no content stored" guard. Everything else is "extended".
const pick = (rows, titles) => titles.map(t => {
  for (const r of rows) for (const p of r.panels) if (p.title === t) return p;
  throw new Error("core: no panel titled " + t);
});
const wide = (p, w, h) => ({ ...p, w, h: h || p.h });
function ccCore({ privacy }) {
  const all = ccRows();
  const stats = pick(all, ["Active users (pseudonymous)", ...(privacy ? ["Privacy check: content or identity rows (must be 0)"] : [])]).map(p => wide(p, privacy ? 12 : 24, 4));
  const rest = pick(all, ["Plugins: loaded vs used", "Skill usage", "Agent usage and efficiency", "MCP server connections", "MCP tool usage", "Tool results: volume, failures, duration", "Cost by repository (USD, estimate)"]);
  return row("Claude Code", [...stats, ...rest]);
}
function ghcpCore({ privacy }) {
  const all = ghcpRows({ allMetrics: false });
  const stats = pick(all, ["Active users (pseudonymous)", ...(privacy ? ["Privacy check: content rows (must be 0)"] : [])]).map(p => wide(p, privacy ? 12 : 24, 4));
  const mcp = table("MCP server connections", `customMetrics\n| where {{TIME}} and name == "github.copilot.mcp.server.connection.count"\n| summarize attempts = sum(value) by outcome = tostring(customDimensions["outcome"])\n| order by attempts desc`, "Aggregate by outcome only; per-server detail is hashed and not shown.");
  const rest = pick(all, ["Skill usage", "Agent usage and efficiency", "Tool calls: volume, errors, duration", "AI credits by repository"]);
  return row("GitHub Copilot", [...stats, ...rest.slice(0, 3), mcp, ...rest.slice(3)]);
}

const VARIANTS = [
  {
    folder: "claude-code", file: "claude-code",
    title: "Claude Code telemetry", uid: "cc-telemetry-rnd",
    intro: [
      "Claude Code only. Matches claude-code/otel-collector-config.yaml: metrics cost.usage + session.count, the 8 allowlisted log events, user ids as user.pseudo_id.",
      "NOT answerable with this allowlist (signals are dropped by the collector): cache hit ratio (api_request), permission rejects (tool_decision), API errors, active time, lines of code.",
    ],
    rows: () => ccRows(),
    core: () => [ccCore({ privacy: true })],
  },
  {
    folder: "copilot", file: "copilot",
    title: "GitHub Copilot telemetry", uid: "ghcp-telemetry-rnd",
    intro: [
      "Copilot only (service github-copilot). Matches copilot/otel-collector-config.yaml: spans except session.timing.*, github.copilot.mcp.* and gen_ai.invoke_agent.* metrics, enduser.pseudo.id passed through as sent.",
    ],
    rows: () => ghcpRows({ allMetrics: false }),
    core: () => [ghcpCore({ privacy: true })],
  },
  {
    folder: "joint", file: "joint",
    title: "AI coding telemetry (Claude Code + Copilot)", uid: "ai-coding-telemetry-joint",
    intro: [
      "Matches joint/otel-collector-config.yaml. Claude Code: same allowlist as claude-code/. Copilot: spans plus github.copilot.mcp.* and gen_ai.invoke_agent.* metrics only, so metric-based panels (lines of code, tool.call.count) are left out and everything else reads spans.",
      "Claude Code ids are salted hashes (user.pseudo_id), Copilot ids are the client's own enduser.pseudo.id. They cannot be joined; never add the two user counts.",
    ],
    // Per-tool privacy tiles are replaced by the single combined one at the end.
    rows: () => [...bothRows(), ...stripPrivacy(ccRows()), ...stripPrivacy(ghcpRows({ allMetrics: false })), bothPrivacy],
    core: () => [ccCore({ privacy: false }), ghcpCore({ privacy: false }), bothPrivacy],
  },
];

// ---------------------------------------------------------------- queries.kql writer
function writeKql(v, rows) {
  const lines = [
    `// ${v.title}: queries. GENERATED by dashboards/build.js (edit that, not this file). Same queries as grafana-dashboard${v.sfx}.json.`,
    ...v.intro.map(s => "// " + s),
    "// Run in the Application Insights resource: Logs (classic table names: traces, customMetrics, dependencies).",
    "// Each query runs on its own. Time range is fixed to 30 days here; Grafana uses the dashboard time picker.",
    "// Department panels use the repo -> department table in dashboards/repo-department.csv (embedded in the query).",
    "// STATUS: the core set was run against Application Insights (real Claude Code and Copilot CLI sessions plus generated demo data); the extended set only partly. Treat both as a starting point.",
    "",
  ];
  let n = 0;
  for (const r of rows) {
    lines.push(`// ===== ${r.title} =====`, "");
    for (const p of r.panels) {
      n++;
      lines.push(`// ${String(n).padStart(2, "0")} ${p.title}`);
      if (p.desc) lines.push(...p.desc.split("\n").map(s => "// " + s));
      lines.push(expand(p.q, "kql"), "");
    }
  }
  fs.writeFileSync(path.join(ROOT, v.folder, `queries${v.sfx}.kql`), lines.join("\n"));
}

// ---------------------------------------------------------------- Grafana writer
const DS = { type: "grafana-azure-monitor-datasource", uid: "${datasource}" };
function gpanel(p, id, x, y) {
  const fmt = p.fmt || "table";
  const o = {
    id, type: { stat: "stat", ts: "timeseries", table: "table", bar: "barchart" }[p.t],
    title: p.title, description: p.desc || "", datasource: DS,
    gridPos: { x, y, w: p.w, h: p.h },
    targets: [{
      refId: "A", datasource: DS, queryType: "Azure Log Analytics",
      azureLogAnalytics: { query: expand(p.q, "grafana"), resultFormat: fmt, resources: ["${resource}"] },
    }],
    fieldConfig: { defaults: {}, overrides: [] }, options: {},
  };
  if (p.unit) o.fieldConfig.defaults.unit = p.unit;
  if (p.t === "stat") {
    o.options = { reduceOptions: { calcs: ["lastNotNull"], fields: "", values: false }, colorMode: "value", graphMode: "none", textMode: "auto" };
    if (p.redAbove !== undefined) o.fieldConfig.defaults.thresholds = { mode: "absolute", steps: [{ color: "green", value: null }, { color: "red", value: p.redAbove + 1 }] };
  }
  if (p.t === "bar") o.options = { orientation: "horizontal", legend: { showLegend: true }, xTickLabelRotation: 0 };
  if (p.t === "ts") o.fieldConfig.defaults.custom = { drawStyle: "line", lineWidth: 2, fillOpacity: 10, showPoints: "auto" };
  return o;
}
function layout(panels, startY, idGen) {
  const out = []; let x = 0, y = startY, rowH = 0;
  for (const p of panels) {
    if (x + p.w > 24) { x = 0; y += rowH; rowH = 0; }
    out.push(gpanel(p, idGen(), x, y));
    x += p.w; rowH = Math.max(rowH, p.h);
  }
  return { panels: out, endY: y + rowH };
}
function writeGrafana(v, rows) {
  let id = 0; const idGen = () => ++id; let y = 0; const panels = [];
  for (const r of rows) {
    const rowObj = { id: idGen(), type: "row", title: r.title, collapsed: r.collapsed, gridPos: { x: 0, y, w: 24, h: 1 }, panels: [] };
    y += 1;
    const lay = layout(r.panels, y, idGen);
    if (r.collapsed) { rowObj.panels = lay.panels; panels.push(rowObj); y += 0; }
    else { panels.push(rowObj, ...lay.panels); y = lay.endY; }
    if (r.collapsed) { y = rowObj.gridPos.y + 1; }
  }
  const dash = {
    __generated: "GENERATED by dashboards/build.js. Edit the generator, not this file.",
    title: v.title, uid: v.uid, tags: ["telemetry", "ai-coding"], schemaVersion: 39, version: 1,
    editable: true, refresh: "", time: { from: "now-30d", to: "now" }, timezone: "browser",
    description: v.intro.join(" "),
    templating: {
      list: [
        { name: "datasource", label: "Azure Monitor data source", type: "datasource", query: "grafana-azure-monitor-datasource", current: {}, hide: 0, refresh: 1, regex: "", options: [] },
        { name: "resource", label: "Application Insights resource ID", type: "textbox", query: "", current: { text: "", value: "" }, hide: 0,
          description: "Full resource ID of the Application Insights COMPONENT (/subscriptions/<id>/resourceGroups/<rg>/providers/microsoft.insights/components/<name>), not the Log Analytics workspace: the queries use the classic table names (traces, customMetrics, dependencies)." },
      ],
    },
    annotations: { list: [] },
    panels,
  };
  fs.writeFileSync(path.join(ROOT, v.folder, `grafana-dashboard${v.sfx}.json`), JSON.stringify(dash, null, 2) + "\n");
  return dash;
}


// ---------------------------------------------------------------- Azure Workbook writer
// Notebook JSON (the serializedData of a microsoft.insights/workbooks resource). Items run against the
// workbook's own source resource (the Application Insights component), time range from the TimeRange parameter.
const crypto = require("crypto");
const guid = seed => { const h = crypto.createHash("sha1").update(seed).digest("hex"); return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`; };
function writeWorkbook(v, rows) {
  const items = [{ type: 1, name: "intro", content: { json: [`# ${v.title}`, ...v.intro.map(s => "- " + s), "", "USD figures are estimates. Department = repository, via dashboards/repo-department.csv."].join("\n") } }];
  items.push({
    type: 9, name: "parameters - time",
    content: {
      version: "KqlParameterItem/1.0", style: "pills", queryType: 0, resourceType: "microsoft.insights/components",
      parameters: [{
        id: guid(v.uid + "/TimeRange"), version: "KqlParameterItem/1.0", name: "TimeRange", label: "Time range", type: 4, isRequired: true,
        value: { durationMs: 86400000 },
        typeSettings: { selectableValues: [3600000, 14400000, 86400000, 259200000, 604800000, 2592000000].map(durationMs => ({ durationMs })), allowCustom: true },
      }],
    },
  });
  let n = 0;
  for (const r of rows) {
    items.push({ type: 1, name: `row ${++n}`, content: { json: `## ${r.title}` } });
    for (const p of r.panels) {
      items.push({ type: 1, name: `text ${++n}`, content: { json: `### ${p.title}` + (p.desc ? `\n\n${p.desc}` : "") } });
      items.push({
        type: 3, name: `query ${n}`,
        content: {
          version: "KqlItem/1.0", query: expand(p.q, "workbook"), size: 1, timeContextFromParameter: "TimeRange",
          queryType: 0, resourceType: "microsoft.insights/components", visualization: "table",
          gridSettings: { formatters: [], filter: false },
        },
      });
    }
  }
  const nb = { version: "Notebook/1.0", items, isLocked: false, fallbackResourceIds: [] };
  fs.writeFileSync(path.join(ROOT, v.folder, `workbook${v.sfx}.json`), JSON.stringify(nb, null, 2) + "\n");
  return nb;
}

// ---------------------------------------------------------------- checks + run
function check(q, title) {
  const bad = [];
  if (/\n\s*\n/.test(q)) bad.push("blank line inside query");
  if (q.includes("{{")) bad.push("unexpanded placeholder");
  const count = (re) => (q.match(re) || []).length;
  if (count(/\(/g) !== count(/\)/g)) bad.push("unbalanced ()");
  if (count(/\[/g) !== count(/\]/g)) bad.push("unbalanced []");
  if ((q.replace(/@"[^"]*"/g, "").match(/"/g) || []).length % 2) bad.push("odd number of quotes");
  if (bad.length) throw new Error(`${title}: ${bad.join(", ")}\n${q}`);
}
// Core is the default output (queries.kql, grafana-dashboard.json); extended goes to *.extended.* and is not
// meant to be imported unless someone asks for more.
for (const base of VARIANTS) {
  for (const kind of ["core", "extended"]) {
    const ext = kind === "extended";
    const v = { ...base, sfx: ext ? ".extended" : "", title: base.title + (ext ? " (extended)" : ""), uid: base.uid + (ext ? "-extended" : "") };
    const rows = ext ? base.rows() : base.core();
    for (const r of rows) for (const p of r.panels) { check(expand(p.q, "kql"), v.folder + " / " + p.title); check(expand(p.q, "grafana"), v.folder + " / " + p.title); check(expand(p.q, "workbook"), v.folder + " / " + p.title); }
    writeKql(v, rows);
    writeGrafana(v, rows);
    if (!ext) writeWorkbook(v, rows);
    JSON.parse(fs.readFileSync(path.join(ROOT, v.folder, `grafana-dashboard${v.sfx}.json`), "utf8"));
    console.log(`${v.folder} ${kind}: ${rows.reduce((a, r) => a + r.panels.length, 0)} panels -> queries${v.sfx}.kql, grafana-dashboard${v.sfx}.json`);
  }
}
