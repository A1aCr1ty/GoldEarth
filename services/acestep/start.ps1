$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$runtime = Join-Path $root ".runtime"
$env:ACESTEP_API_HOST = "127.0.0.1"
$env:ACESTEP_API_PORT = "8001"
$env:ACESTEP_LM_MODEL_PATH = "acestep-5Hz-lm-0.6B"
$env:ACESTEP_LM_BACKEND = "pt"
$env:ACESTEP_OFFLOAD_TO_CPU = "true"

& (Join-Path $runtime ".venv\Scripts\acestep-api.exe") --host 127.0.0.1 --port 8001
