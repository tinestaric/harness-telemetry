# Dashboards and queries

`node dashboards/build.js` regenerates, in `claude-code/`, `copilot/` and `joint/`:

- `queries.kql`: the core queries, one per panel, each runnable on its own in Application Insights > Logs.
- `grafana-dashboard.json`: the same queries as an Azure Managed Grafana dashboard (Azure Monitor data source).
- `workbook.json`: the same queries as an Azure Workbook (Notebook JSON).
- `*.extended.*`: a larger set (hooks, trigger quality, cost by model/day, version drift, side-by-side comparison, a per-person row). Not the default on purpose.

Change `build.js` (panels) or `repo-department.csv` (department mapping) and re-run; the outputs are generated, so edit the generator, not them.

## Department = repository
Identity is hashed, so department comes from `repo-department.csv`: `project` or `project/repo` mapped to a department. `NormRepo` reduces Claude Code's repository URLs and the Copilot CLI's `org/project/repo` paths to the same lower-case `project/repo` key. A repo row overrides its project row. The rows in the CSV are examples.

## Import
- **Grafana:** Dashboards > New > Import, upload the JSON, pick the Azure Monitor data source and set the `resource` variable to the full resource ID of your Application Insights component (not the Log Analytics workspace: the queries use the classic table names `traces`, `customMetrics`, `dependencies`).
- **Workbook:** deploy `workbook.json` as the `serializedData` of a `microsoft.insights/workbooks` resource with `sourceId` set to the same component.

## Try it without real data
`node dashboards/seed-demo-data.js` sends generated users and events through your own collector (set `COLLECTOR_URL`, and `COLLECTOR_INGEST_TOKEN` or a `joint/.env`). Records are marked: users are `@synthetic.example`, ids start with `synth-`, and every resource carries `data.synthetic=true`.

## Not covered by the allowlist
Cache hit ratio, permission rejects, API errors, active time and lines of code are dropped by the Claude Code collector, so no panel answers them. Copilot reports no repository on current builds, so its cost by repository is empty.
