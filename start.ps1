$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$python = Join-Path $PSScriptRoot '.venv/Scripts/python.exe'
if (-not (Test-Path -LiteralPath $python)) {
    throw 'Missing .venv. Run: py -3.11 -m venv .venv; .venv/Scripts/python.exe -m pip install -r requirements.txt'
}
& $python -c "import fastapi, uvicorn, numpy, ifcopenshell, pye57, trimesh, rtree"
if ($LASTEXITCODE -ne 0) { throw 'Install Python dependencies: .venv/Scripts/python.exe -m pip install -r requirements.txt' }
if (-not (Test-Path -LiteralPath 'frontend/package.json')) { throw 'Frontend source is missing: expected frontend/package.json' }
$npm = (Get-Command npm.cmd -ErrorAction Stop).Source
$cache = Join-Path $PSScriptRoot '.hemyrso/npm-cache'
Push-Location -LiteralPath 'frontend'
try {
    if (-not (Test-Path -LiteralPath 'node_modules')) {
        if (Test-Path -LiteralPath 'package-lock.json') { & $npm --cache $cache ci }
        else { & $npm --cache $cache install }
        if ($LASTEXITCODE -ne 0) { throw 'Frontend dependency installation failed' }
    }
    & $npm --cache $cache run build
    if ($LASTEXITCODE -ne 0) { throw 'Frontend build failed' }
    if (-not (Test-Path -LiteralPath 'dist/index.html')) { throw 'Frontend build did not produce dist/index.html' }
}
finally { Pop-Location }
Write-Host 'Open http://127.0.0.1:8765 . Press Ctrl+C to stop.'
& $python -m uvicorn hemyrso.app:app --host 127.0.0.1 --port 8765
if ($LASTEXITCODE -ne 0) { throw 'Local server stopped with an error' }
