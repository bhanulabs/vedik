# Dot-source before building:  . .\scripts\dev-env.ps1
# - Selects the pinned Node version (fnm, from .node-version)
# - Points node-gyp at the uv-managed Python. On Windows the Microsoft Store "python.exe" alias
#   in WindowsApps often shadows it on PATH, and node-gyp can't use that stub.

# Note: this file is dot-sourced, so don't change $ErrorActionPreference. It would leak into the
# caller's shell and turn native tools' stderr output into terminating errors.
$repoRoot = Split-Path -Parent $PSScriptRoot

fnm env --use-on-cd --shell powershell | Out-String | Invoke-Expression
Push-Location $repoRoot
try { fnm use --install-if-missing | Out-Null } finally { Pop-Location }

$python = (uv python find 3.12).Trim()
if (-not (Test-Path $python)) { throw 'Python 3.12 not found. Run: uv python install 3.12 --default' }
$env:PYTHON = $python
$env:npm_config_python = $python

Write-Host "node   $(node --version)"
Write-Host "pnpm   $(pnpm --version)"
Write-Host "python $python"
