// SYNTHETIC demo data for the dashboards. Sends fake Claude Code events/metrics and fake Copilot spans/metrics
// to your collector (so the allowlist, pseudonymization and content scrub all apply to them).
//   node dashboards/seed-demo-data.js [--dry]
// Env: COLLECTOR_URL (default http://localhost:4318), COLLECTOR_INGEST_TOKEN (default: read from joint/.env)
// Everything is marked: users are *@synthetic.example, session/conversation ids start with "synth-",
// repos are under example-org, and every resource carries data.synthetic=true. NEVER present it as real usage.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DRY = process.argv.includes("--dry");
const URL = process.env.COLLECTOR_URL || "http://localhost:4318";
let TOKEN = process.env.COLLECTOR_INGEST_TOKEN;
if (!TOKEN) {
  const m = fs.readFileSync(path.join(__dirname, "..", "joint", ".env"), "utf8").match(/^COLLECTOR_INGEST_TOKEN=(.*)$/m);
  TOKEN = m && m[1].trim();
}
if (!DRY && !TOKEN) throw new Error("no ingest token");

// ---- deterministic PRNG so reruns give the same shape
let seed = 20261017;
const rnd = () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const pick = a => a[Math.floor(rnd() * a.length)];
const chance = p => rnd() < p;
const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const hex = n => Array.from({ length: n }, () => Math.floor(rnd() * 16).toString(16)).join("");
const uuid = () => `${hex(8)}-${hex(4)}-${hex(4)}-${hex(4)}-${hex(12)}`;

// ---- time window: from about three hours ago up to now
const NOW = Date.now();
const START = NOW - 170 * 60000;
const nano = ms => String(BigInt(Math.round(ms)) * 1000000n);

// ---- OTLP JSON helpers (Claude Code sends string attributes)
const kvS = o => Object.entries(o).filter(([, v]) => v !== undefined && v !== "").map(([key, v]) => ({ key, value: { stringValue: String(v) } }));
const kvT = o => Object.entries(o).filter(([, v]) => v !== undefined).map(([key, v]) => ({ key, value: typeof v === "number" ? (Number.isInteger(v) ? { intValue: String(v) } : { doubleValue: v }) : { stringValue: String(v) } }));
const res = (service, extra = {}) => ({ attributes: kvS({ "service.name": service, "data.synthetic": "true", ...extra }) });

// ---- catalog
const VERSIONS = ["2.1.302", "2.1.302", "2.1.302", "2.1.301", "2.1.300"];
const PLUGINS = [
  { name: "bc-dev-toolkit", adopt: 0.85, use: 0.8, skills: ["al-explain", "al-test-scaffold", "al-obsolete-fix"], agents: ["al-reviewer"], mcp: ["bc-docs"] },
  { name: "code-review-helper", adopt: 0.7, use: 0.6, skills: ["review-pr", "review-summary"], agents: ["pr-reviewer"], mcp: [] },
  { name: "azure-devops-tools", adopt: 0.5, use: 0.5, skills: ["link-workitem", "pr-template"], agents: [], mcp: ["azure-devops"] },
  { name: "docs-writer", adopt: 0.6, use: 0.3, skills: ["draft-readme", "changelog"], agents: [], mcp: [] },
  { name: "test-gen", adopt: 0.4, use: 0.15, skills: ["gen-unit-tests"], agents: ["test-writer"], mcp: [] },
  { name: "legacy-migrator", adopt: 0.3, use: 0.04, skills: ["c-al-to-al"], agents: [], mcp: [] },
  { name: "security-linter", adopt: 0.25, use: 0, skills: ["scan-secrets"], agents: [], mcp: [] },
];
const BUNDLED_SKILLS = ["simplify", "keybindings-help", "claude-api"];
const REPOS = [
  "https://dev.azure.com/example-org/project%20alpha/_git/project%20alpha",
  "https://dev.azure.com/example-org/project%20alpha/_git/alpha-integrations",
  "https://dev.azure.com/example-org/project%20bravo/_git/project%20bravo",
  "https://dev.azure.com/example-org/internal%20tools/_git/plugin-marketplace",
  "https://dev.azure.com/example-org/internal%20tools/_git/build-scripts",
  "https://dev.azure.com/example-org/support%20portal/_git/support%20portal",
  "https://dev.azure.com/example-org/research%20lab/_git/agent-experiments",
  "https://github.com/example-org/plugin-samples",
];
const MODELS = [["claude-sonnet-5-5", 0.55], ["claude-opus-5-5", 0.2], ["claude-haiku-5-5", 0.25]];
const pickModel = () => { let r = rnd(), a = 0; for (const [m, p] of MODELS) { a += p; if (r < a) return m; } return MODELS[0][0]; };
const COST_PER_CALL = { "claude-opus-5-5": [0.15, 1.4], "claude-sonnet-5-5": [0.03, 0.4], "claude-haiku-5-5": [0.004, 0.05] };
const TOOLS = ["Bash", "Bash", "Read", "Read", "Read", "Edit", "Edit", "Grep", "Glob", "Write", "Agent"];

// ---- users
const NUSERS = 14;
const users = Array.from({ length: NUSERS }, (_, i) => {
  const plugins = PLUGINS.filter(p => chance(p.adopt));
  return {
    n: i + 1, email: `dev${String(i + 1).padStart(2, "0")}@synthetic.example`, id: hex(64), acct: uuid(),
    sessions: chance(0.25) ? int(1, 2) : int(3, 8),   // a few light users, most regular
    repos: [pick(REPOS), pick(REPOS)], plugins, ver: pick(VERSIONS),
    ghcp: i < 8, ghcpId: hex(32),
  };
});

// ---- Claude Code
const logs = [], metrics = [];
function ccLog(event, t, base, attrs) {
  logs.push({ timeUnixNano: nano(t), observedTimeUnixNano: nano(t), body: { stringValue: `claude_code.${event}` },
    attributes: kvS({ "event.name": event, "event.timestamp": new Date(t).toISOString(), ...base, ...attrs }) });
}
function ccMetric(name, t, base, attrs, value, unit) {
  metrics.push({ name, unit, sum: { aggregationTemporality: 1, isMonotonic: true, dataPoints: [{ timeUnixNano: nano(t), startTimeUnixNano: nano(t - 1000), asDouble: value, attributes: kvS({ ...base, ...attrs }) }] } });
}
for (const u of users) {
  for (let s = 0; s < u.sessions; s++) {
    const repo = pick(u.repos);
    const sid = `synth-${hex(8)}-${u.n}-${s}`;
    let t = START + rnd() * (NOW - START - 8 * 60000);
    const base = { "user.email": u.email, "user.id": u.id, "user.account_uuid": u.acct, "session.id": sid, "app.version": u.ver, "vcs.repository.url.full": repo, "organization.id": "synthetic-org", "terminal.type": "vscode" };
    ccMetric("claude_code.session.count", t, base, {}, 1, "{count}");
    for (const p of u.plugins) {
      ccLog("plugin_loaded", t += 200, base, { "plugin.name": p.name, "marketplace.name": "global-rnd" });
      for (const m of p.mcp) ccLog("mcp_server_connection", t += 150, base, { server_name: `plugin:${p.name}:${m}`, "plugin.name": p.name, status: chance(m === "azure-devops" ? 0.25 : 0.04) ? "failed" : "connected" });
      ccLog("hook_registered", t += 50, base, { hook_event: "PostToolUse", hook_source: "plugin", "plugin.name": p.name });
    }
    ccLog("mcp_server_connection", t += 100, base, { server_name: "claude.ai Gmail", status: "connected" });
    // work
    const model = pickModel();
    const calls = int(4, 14);
    for (let k = 0; k < calls; k++) {
      t += int(5, 40) * 1000;
      const tool = pick(TOOLS);
      const ok = chance(tool === "Bash" ? 0.9 : 0.97) ? "true" : "false";
      if (tool === "Agent") {
        // subagent
        const built = chance(0.5);
        const pa = u.plugins.filter(p => p.agents.length);
        const useP = !built && pa.length;
        const pl = useP ? pick(pa) : null;
        ccLog("subagent_completed", t, base, { agent_type: pl ? `${pl.name}:${pick(pl.agents)}` : pick(["Explore", "general-purpose", "Explore"]), "agent.source": pl ? "plugin" : "built-in", total_tokens: int(8000, 90000), total_tool_uses: int(2, 25), duration_ms: int(4000, 120000) });
      } else if (chance(0.07) && u.plugins.some(p => p.mcp.length)) {
        const p = pick(u.plugins.filter(x => x.mcp.length)); const m = pick(p.mcp);
        ccLog("tool_result", t, base, { tool_name: "mcp_tool", success: ok, duration_ms: int(200, 5000),
          tool_parameters: JSON.stringify({ mcp_server_name: `plugin:${p.name}:${m}`, mcp_tool_name: pick(["search_docs", "get_workitem", "list_objects"]) }),
          tool_input: "SYNTHETIC-TOOL-INPUT-MARKER do-not-store" });
      } else {
        ccLog("tool_result", t, base, { tool_name: tool, success: ok, duration_ms: int(20, tool === "Bash" ? 9000 : 600), tool_input: "SYNTHETIC-TOOL-INPUT-MARKER do-not-store" });
      }
      if (chance(0.5)) ccLog("hook_execution_complete", t + 30, base, { hook_event: "PostToolUse", hook_name: "PostToolUse:Edit", num_blocking: chance(0.03) ? 1 : 0, num_non_blocking_error: chance(0.05) ? 1 : 0, total_duration_ms: int(80, 900) });
      // cost per call
      const [lo, hi] = COST_PER_CALL[model];
      ccMetric("claude_code.cost.usage", t, base, { model, effort: pick(["low", "medium", "medium", "high"]), query_source: "main" }, lo + rnd() * (hi - lo), "USD");
    }
    // skills: plugin skills depending on how much this plugin is actually used
    for (const p of u.plugins) {
      if (!chance(p.use)) continue;
      const n = int(1, 3);
      for (let i = 0; i < n; i++) ccLog("skill_activated", t += 4000, base, { "skill.name": `${p.name}:${pick(p.skills)}`, "skill.source": "plugin", "plugin.name": p.name, invocation_trigger: chance(0.7) ? "claude-proactive" : "user-invoked" });
    }
    if (chance(0.3)) ccLog("skill_activated", t += 3000, base, { "skill.name": pick(BUNDLED_SKILLS), "skill.source": "bundled", invocation_trigger: "claude-proactive" });
    if (chance(0.12)) ccLog("plugin_installed", t += 1000, base, { "plugin.name": pick(PLUGINS).name, "marketplace.name": "global-rnd" });
  }
}

// ---- Copilot (CLI-like spans; current builds send no repo, so none here either)
const spans = [], ghMetrics = [];
const GH_MODELS = ["claude-sonnet-5.5", "claude-sonnet-5.5", "gpt-5.1", "claude-haiku-5.5"];
function span(trace, parent, name, kind, t0, dur, attrs) {
  const id = hex(16);
  spans.push({ traceId: trace, spanId: id, parentSpanId: parent, name, kind, startTimeUnixNano: nano(t0), endTimeUnixNano: nano(t0 + dur), attributes: kvT(attrs), status: {} });
  return id;
}
for (const u of users.filter(x => x.ghcp)) {
  const convs = int(2, 6);
  for (let c = 0; c < convs; c++) {
    const trace = hex(32), conv = `synth-${uuid()}`;
    let t = START + rnd() * (NOW - START - 6 * 60000);
    const model = pick(GH_MODELS);
    const nChat = int(2, 7);
    let total = 0, inTok = 0, outTok = 0;
    const root = hex(16);
    const chats = [];
    for (let i = 0; i < nChat; i++) {
      const credits = 0.4 + rnd() * (model.startsWith("claude-haiku") ? 1.5 : 6);
      const ni = int(9000, 60000), no = int(80, 900);
      total += credits; inTok += ni; outTok += no;
      chats.push({ credits, ni, no });
    }
    const sk = u.plugins.some(p => p.skills.length) && chance(0.4) ? pick(pick(u.plugins).skills) : null;
    // root invoke_agent (builtin main session), cost = sum of chat spans
    const dur = nChat * int(3000, 9000);
    spans.push({ traceId: trace, spanId: root, parentSpanId: "", name: "invoke_agent", kind: 1, startTimeUnixNano: nano(t), endTimeUnixNano: nano(t + dur),
      attributes: kvT({ "gen_ai.operation.name": "invoke_agent", "gen_ai.conversation.id": conv, "enduser.pseudo.id": u.ghcpId, "github.copilot.agent.type": "builtin", "gen_ai.usage.input_tokens": inTok, "gen_ai.usage.output_tokens": outTok, "github.copilot.nano_aiu": Math.round(total * 1e9) }), status: {} });
    let tt = t;
    chats.forEach(ch => {
      span(trace, root, `chat ${model}`, 3, tt += 800, int(1500, 7000), { "gen_ai.operation.name": "chat", "gen_ai.conversation.id": conv, "gen_ai.request.model": model, "gen_ai.response.model": model,
        "gen_ai.request.reasoning.level": pick(["low", "medium", "medium"]), "gen_ai.usage.input_tokens": ch.ni, "gen_ai.usage.output_tokens": ch.no, "gen_ai.usage.cache_read.input_tokens": Math.round(ch.ni * (0.4 + rnd() * 0.5)), "gen_ai.usage.cache_write.input_tokens": int(0, 9000), "github.copilot.nano_aiu": Math.round(ch.credits * 1e9) });
    });
    const nTools = int(1, 8);
    for (let i = 0; i < nTools; i++) {
      const tool = pick(["powershell", "powershell", "view", "view", "grep", "edit", "glob"]);
      span(trace, root, `execute_tool ${tool}`, 1, tt += 500, int(30, 9000), { "gen_ai.operation.name": "execute_tool", "gen_ai.conversation.id": conv, "gen_ai.tool.name": tool, ...(chance(0.06) ? { "error.type": "ToolError" } : {}) });
    }
    if (sk) span(trace, root, `execute_tool skill`, 1, tt += 400, 200, { "gen_ai.operation.name": "execute_tool", "gen_ai.conversation.id": conv, "gen_ai.tool.name": "skill", "gen_ai.skill.name": sk });
    if (chance(0.3)) {
      const ag = pick(["blog-agent", "al-reviewer", "pr-reviewer", "test-writer"]);
      const c2 = 0.2 + rnd() * 1.2;
      spans.push({ traceId: trace, spanId: hex(16), parentSpanId: root, name: `invoke_agent ${ag}`, kind: 1, startTimeUnixNano: nano(tt += 300), endTimeUnixNano: nano(tt + 6000),
        attributes: kvT({ "gen_ai.operation.name": "invoke_agent", "gen_ai.conversation.id": conv, "enduser.pseudo.id": u.ghcpId, "gen_ai.agent.name": ag, "github.copilot.agent.type": chance(0.5) ? "custom" : "plugin", "gen_ai.usage.input_tokens": int(1500, 9000), "gen_ai.usage.output_tokens": int(100, 600), "github.copilot.nano_aiu": Math.round(c2 * 1e9) }), status: {} });
    }
    const outcome = chance(0.7) ? "success" : "failure";
    ghMetrics.push({ name: "github.copilot.mcp.server.connection.count", unit: "{connection}", sum: { aggregationTemporality: 1, isMonotonic: true, dataPoints: [{ timeUnixNano: nano(t), startTimeUnixNano: nano(t - 1000), asInt: String(int(1, 4)), attributes: kvS({ outcome }) }] } });
  }
}

// ---- send
const chunk = (a, n) => Array.from({ length: Math.ceil(a.length / n) }, (_, i) => a.slice(i * n, (i + 1) * n));
async function post(p, body) {
  const r = await fetch(URL + p, { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${TOKEN}` }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${p} -> ${r.status} ${await r.text()}`);
}
(async () => {
  const stats = { users: users.length, ccLogs: logs.length, ccMetrics: metrics.length, ghSpans: spans.length, ghMetrics: ghMetrics.length, window: `${new Date(START).toISOString()} .. ${new Date(NOW).toISOString()}` };
  console.log(stats);
  if (DRY) return;
  const ccRes = res("claude-code");
  for (const c of chunk(logs, 400)) await post("/v1/logs", { resourceLogs: [{ resource: ccRes, scopeLogs: [{ scope: { name: "com.anthropic.claude_code.events" }, logRecords: c }] }] });
  for (const c of chunk(metrics, 400)) await post("/v1/metrics", { resourceMetrics: [{ resource: ccRes, scopeMetrics: [{ scope: { name: "com.anthropic.claude_code" }, metrics: c }] }] });
  const ghRes = res("github-copilot", { "service.version": "1.0.100-1" });
  for (const c of chunk(spans, 400)) await post("/v1/traces", { resourceSpans: [{ resource: ghRes, scopeSpans: [{ scope: { name: "github.copilot" }, spans: c }] }] });
  for (const c of chunk(ghMetrics, 200)) await post("/v1/metrics", { resourceMetrics: [{ resource: ghRes, scopeMetrics: [{ scope: { name: "github.copilot" }, metrics: c }] }] });
  console.log("sent");
})().catch(e => { console.error(e); process.exit(1); });
