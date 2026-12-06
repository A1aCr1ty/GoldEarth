$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$bootstrap = Join-Path $root ".bootstrap"
$runtime = Join-Path $root ".runtime"
$env:UV_CACHE_DIR = Join-Path $root ".uv-cache"

if (-not (Test-Path (Join-Path $bootstrap "Scripts\python.exe"))) {
    python -m venv $bootstrap
}
& (Join-Path $bootstrap "Scripts\python.exe") -m pip install --upgrade pip uv
if (-not (Test-Path $runtime)) {
    git clone --depth 1 https://github.com/ace-step/ACE-Step-1.5.git $runtime
}
& (Join-Path $bootstrap "Scripts\uv.exe") sync --project $runtime
Write-Host "ACE-Step 1.5 installation completed. Run start.ps1 to launch the API server."
