param([switch]$Legacy)

$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$python = Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
if (-not (Test-Path -LiteralPath $python)) {
    throw 'Missing .venv. Run: py -3.11 -m venv .venv; .venv/Scripts/python.exe -m pip install -r requirements.txt'
}
& $python -c "import fastapi, uvicorn, numpy, pye57, trimesh, rtree, multipart"
if ($LASTEXITCODE -ne 0) { throw 'Install Python dependencies: .venv/Scripts/python.exe -m pip install -r requirements.txt' }
if ($Legacy) {
    & $python -c "import ifcopenshell"
    if ($LASTEXITCODE -ne 0) { throw 'The legacy IFC importer requires ifcopenshell from requirements.txt' }
}
if (-not (Test-Path -LiteralPath 'package.json')) { throw 'Frontend source is missing: expected package.json in the project root' }
$npm = (Get-Command npm.cmd -ErrorAction Stop).Source
$cache = Join-Path $PSScriptRoot '.hemyrso/npm-cache'
$buildTask = if ($Legacy) { 'build' } else { 'build:web' }
$buildDirectory = if ($Legacy) { 'frontend/dist' } else { 'web/dist' }
$requiredFrontendPackage = if ($Legacy) { 'node_modules/esbuild/package.json' } else { 'node_modules/vite/package.json' }
if (-not (Test-Path -LiteralPath $requiredFrontendPackage)) {
    if (Test-Path -LiteralPath 'package-lock.json') { & $npm --cache $cache ci }
    else { & $npm --cache $cache install }
    if ($LASTEXITCODE -ne 0) { throw 'Frontend dependency installation failed' }
}
& $npm --cache $cache run $buildTask
if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed' }
if (-not (Test-Path -LiteralPath (Join-Path $buildDirectory 'index.html'))) { throw "Frontend build did not produce $buildDirectory/index.html" }
Write-Host 'Open http://127.0.0.1:8765 . Press Ctrl+C to stop.'
$previousFrontend = $env:HEMYRSO_FRONTEND
try {
    $env:HEMYRSO_FRONTEND = $buildDirectory
    & $python -m uvicorn hemyrso.app:app --host 127.0.0.1 --port 8765
    if ($LASTEXITCODE -ne 0) { throw 'Local server stopped with an error' }
} finally {
    $env:HEMYRSO_FRONTEND = $previousFrontend
}
