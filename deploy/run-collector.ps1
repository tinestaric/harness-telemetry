# Runs one of the sample collectors natively against Application Insights.
#   .\deploy\run-collector.ps1 -Config joint          (or claude-code, copilot)
# Needs otelcol-contrib.exe (contrib build, not core) in ..\bin and a git-ignored deploy\.env with:
#   APPLICATIONINSIGHTS_CONNECTION_STRING, COLLECTOR_INGEST_TOKEN, PSEUDONYM_SALT (claude-code and joint only)
param([ValidateSet("claude-code", "copilot", "joint")] [string] $Config = "joint")
$root = $PSScriptRoot
$envFile = Join-Path $root ".env"
if (-not (Test-Path $envFile)) { throw "Missing $envFile" }
Get-Content $envFile | Where-Object { $_ -match '^\s*[^#].*=' } | ForEach-Object {
    $k, $v = $_ -split '=', 2
    [Environment]::SetEnvironmentVariable($k.Trim(), $v.Trim(), "Process")
}
& (Join-Path $root "..\bin\otelcol-contrib.exe") --config (Join-Path $root "..\$Config\otel-collector-config.yaml")
