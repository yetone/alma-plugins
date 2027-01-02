param(
  [string]$PluginDir = (Join-Path $HOME '.config\alma\plugins\alma-bridge-manager'),
  [switch]$NoRefresh
)
$ErrorActionPreference = 'Stop'
$src = Split-Path -Parent $PSScriptRoot
Write-Host "Installing Alma Bridge Manager from $src to $PluginDir"
New-Item -ItemType Directory -Force -Path $PluginDir | Out-Null
foreach ($item in @('manifest.json', 'main.mjs', 'icon.svg', 'README.md', 'LICENSE', 'package.json', 'lib', 'bridges', 'scripts')) {
  $p = Join-Path $src $item
  if (Test-Path $p) {
    Copy-Item -Path $p -Destination $PluginDir -Recurse -Force
  }
}
Write-Host "Files copied. Refresh Alma plugins to activate."
if (-not $NoRefresh) {
  try {
    $r = Invoke-RestMethod -Method Post -Uri 'http://127.0.0.1:23001/api/plugins/refresh' -TimeoutSec 10
    Write-Host "Alma plugin refresh requested."
  } catch {
    Write-Host "Alma is not running or refresh failed: $($_.Exception.Message)"
    Write-Host "Start Alma or open Settings -> Plugins -> Refresh manually."
  }
}
