$ErrorActionPreference = "Stop"

$root = Split-Path -Parent $PSScriptRoot
$url = "http://127.0.0.1:3000/auth/status"

try {
    $response = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2
    if ($response.StatusCode -eq 200) {
        exit 0
    }
} catch {
}

$node = (Get-Command node.exe -ErrorAction Stop).Source
$entry = Join-Path $root "scripts\start-xiaxingqiu.mjs"
$logDirectory = Join-Path $root ".runlogs"
New-Item -ItemType Directory -Path $logDirectory -Force | Out-Null

$process = Start-Process -FilePath $node `
    -ArgumentList ('"{0}"' -f $entry) `
    -WorkingDirectory $root `
    -WindowStyle Hidden `
    -RedirectStandardOutput (Join-Path $logDirectory "xiaxingqiu.out.log") `
    -RedirectStandardError (Join-Path $logDirectory "xiaxingqiu.err.log") `
    -PassThru

for ($attempt = 0; $attempt -lt 30; $attempt++) {
    Start-Sleep -Milliseconds 500
    try {
        $response = Invoke-WebRequest -Uri $url -UseBasicParsing -TimeoutSec 2
        if ($response.StatusCode -eq 200) {
            exit 0
        }
    } catch {
    }
    if ($process.HasExited) {
        throw "Xiaxingqiu exited with code $($process.ExitCode). See .runlogs\xiaxingqiu.err.log"
    }
}

throw "Xiaxingqiu did not become ready within 15 seconds. See .runlogs\xiaxingqiu.err.log"
