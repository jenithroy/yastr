param(
  [switch]$InstallTasks,
  [switch]$RotateToken,
  [switch]$EngineOnly,
  [switch]$GatewayOnly,
  [switch]$TunnelOnly
)

$ErrorActionPreference = 'Stop'
$RepoRoot = Resolve-Path (Join-Path $PSScriptRoot '..')
Set-Location $RepoRoot

$EnvFile = Join-Path $env:USERPROFILE '.yastr-memory\gateway.env'
$TunnelConfig = Join-Path $env:USERPROFILE '.cloudflared\yastr-tunnel.yml'
$CloudflaredExe = 'C:\Program Files (x86)\cloudflared\cloudflared.exe'
if (-not (Test-Path $CloudflaredExe)) {
  $cmd = Get-Command cloudflared -ErrorAction SilentlyContinue
  if ($cmd) { $CloudflaredExe = $cmd.Source }
}

# Ensure built artifacts exist
if (-not (Test-Path (Join-Path $RepoRoot 'apps\memory-mcp\dist\http.js'))) {
  Write-Host 'Building @yastr/memory-mcp...' -ForegroundColor Cyan
  npm run build --workspace=@yastr/memory-mcp
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}
if (-not (Test-Path (Join-Path $RepoRoot 'apps\engine\dist\server.js'))) {
  Write-Host 'Building @yastr/engine...' -ForegroundColor Cyan
  npm run build --workspace=@yastr/ontology
  npm run build --workspace=@yastr/engine
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

# Initialize tokens + gateway.env if missing or rotation requested
if (-not (Test-Path $EnvFile) -or $RotateToken) {
  Write-Host 'Initializing Local AI + Engine credentials...' -ForegroundColor Cyan
  if ($RotateToken) {
    node apps/memory-mcp/dist/cli.js remote-init --rotate
  } else {
    node apps/memory-mcp/dist/cli.js remote-init
  }
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
}

if ($InstallTasks) {
  $LauncherPath = Join-Path $RepoRoot 'scripts\start-local-ai-gateway.ps1'
  $StartupDir = Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\Startup'
  $VbsPath = Join-Path $StartupDir 'YastrLocalAIStack.vbs'

  Write-Host 'Installing Windows per-user Startup launcher (no Admin required)...' -ForegroundColor Cyan
  $vbsLines = @(
    'Set WshShell = CreateObject("WScript.Shell")',
    "WshShell.Run ""powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File """"$LauncherPath"""" -GatewayOnly"", 0, False",
    "WshShell.Run ""powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File """"$LauncherPath"""" -EngineOnly"", 0, False"
  )
  if ((Test-Path $TunnelConfig) -and (Test-Path $CloudflaredExe)) {
    $vbsLines += "WshShell.Run ""powershell.exe -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File """"$LauncherPath"""" -TunnelOnly"", 0, False"
  }
  Set-Content -Path $VbsPath -Value ($vbsLines -join "`r`n") -Encoding ascii
  Write-Host "Startup launcher written: $VbsPath" -ForegroundColor Green

  Write-Host 'Registering nightly 02:30 AM dreaming task (YastrNightlyDream)...' -ForegroundColor Cyan
  schtasks /Create /F /TN 'YastrNightlyDream' /SC DAILY /ST 02:30 /TR "cmd /c cd /d `"$RepoRoot`" && npm run memory:dream"
  if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }

  Write-Host 'Done! Local AI Gateway, LadybugDB Engine, and Cloudflare Tunnel auto-start at logon; dreaming runs nightly at 02:30.' -ForegroundColor Green
  exit 0
}

if ($GatewayOnly) {
  node apps/memory-mcp/dist/http.js
  exit $LASTEXITCODE
}

if ($EngineOnly) {
  node apps/engine/dist/server.js
  exit $LASTEXITCODE
}

if ($TunnelOnly) {
  if (-not (Test-Path $TunnelConfig)) { throw "Missing tunnel config at $TunnelConfig" }
  if (-not (Test-Path $CloudflaredExe)) { throw "cloudflared.exe not found" }
  & $CloudflaredExe tunnel --config $TunnelConfig run yastr-local-ai
  exit $LASTEXITCODE
}

Write-Host "Starting yastr Local AI Gateway (4141) + DuckDB/LadybugDB Engine (8080)..." -ForegroundColor Green
$engineProc = Start-Process -FilePath 'node' -ArgumentList 'apps/engine/dist/server.js' -WorkingDirectory $RepoRoot -PassThru -NoNewWindow
try {
  node apps/memory-mcp/dist/http.js
} finally {
  if ($engineProc -and -not $engineProc.HasExited) {
    Stop-Process -Id $engineProc.Id -Force -ErrorAction SilentlyContinue
  }
}
