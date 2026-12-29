param(
  [switch]$InstallTasks,
  [switch]$RotateToken
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $RepoRoot

$EnvFile = Join-Path $env:USERPROFILE '.yastr-memory\gateway.env'

# Ensure built artifacts exist
if (-not (Test-Path (Join-Path $RepoRoot 'apps\memory-mcp\dist\http.js'))) {
  Write-Host 'Building @yastr/memory-mcp...' -ForegroundColor Cyan
  npm run build --workspace=@yastr/memory-mcp
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

# Initialize token + gateway.env if missing or rotation requested
if (-not (Test-Path $EnvFile) -or $RotateToken) {
  Write-Host 'Initializing Local AI Gateway credentials...' -ForegroundColor Cyan
  if ($RotateToken) {
    node apps/memory-mcp/dist/cli.js remote-init --rotate
  } else {
    node apps/memory-mcp/dist/cli.js remote-init
  }
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if ($InstallTasks) {
  $LauncherPath = Join-Path $RepoRoot 'scripts\start-local-ai-gateway.ps1'
  Write-Host 'Registering Windows Scheduled Tasks (Gateway at logon + Nightly Dreaming at 02:30)...' -ForegroundColor Cyan

  schtasks /Create /F /TN 'YastrLocalAIGateway' /SC ONLOGON /TR "powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$LauncherPath`""
  schtasks /Create /F /TN 'YastrNightlyDream' /SC DAILY /ST 02:30 /TR "cmd /c cd /d `"$RepoRoot`" && npm run memory:dream"

  Write-Host 'Scheduled tasks installed: YastrLocalAIGateway (on logon) and YastrNightlyDream (daily 02:30).' -ForegroundColor Green
  exit 0
}

Write-Host "Starting yastr Local AI + LadybugDB Memory MCP Gateway using $EnvFile ..." -ForegroundColor Green
node apps/memory-mcp/dist/http.js
