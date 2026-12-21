$ErrorActionPreference = "Stop"
$revision = "a4af8c73b618e9c6c60d483be5fb590f4e5cdfd5"
$root = Resolve-Path "$PSScriptRoot/../.."
$src = "$root/.runlogs/ArcMD"
$out = "$root/app/public/arcmd"
if (!(Test-Path $src)) {
    git clone --revision=$revision --depth=1 https://github.com/Ciao1019/ArcMD.git $src
}
if ((git -C $src rev-parse HEAD) -ne $revision -or (git -C $src status --porcelain -- internal/document go.mod go.sum LICENSE)) { throw "Expected clean ArcMD $revision" }
$goRoot = go env GOROOT
New-Item -ItemType Directory -Force $out | Out-Null
Push-Location $src
try {
    $oldOS, $oldArch = $env:GOOS, $env:GOARCH
    $env:GOOS = "js"
    $env:GOARCH = "wasm"
    New-Item -ItemType Directory -Force cmd/goldearth | Out-Null
    Copy-Item "$PSScriptRoot/main.go" cmd/goldearth/main.go
    go build -trimpath -ldflags="-s -w" -o "$out/engine.wasm" ./cmd/goldearth
    if ($LASTEXITCODE) { throw "ArcMD build failed" }
    $textModule = go list -m -f "{{.Dir}}" golang.org/x/text
    Copy-Item -Force "$textModule/LICENSE" "$out/x-text-LICENSE.txt"
    (Get-Item "$out/x-text-LICENSE.txt").IsReadOnly = $false
    Copy-Item LICENSE "$out/ArcMD-LICENSE.txt"
    Copy-Item "$goRoot/LICENSE" "$out/Go-LICENSE.txt"
    Copy-Item "$goRoot/lib/wasm/wasm_exec.js" "$root/app/src/components/markdown/wasm_exec.js"
} finally {
    $env:GOOS, $env:GOARCH = $oldOS, $oldArch
    Pop-Location
}
