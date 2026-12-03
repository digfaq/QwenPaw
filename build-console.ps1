<#
.SYNOPSIS
    Build the QwenPaw console frontend and install into the Python package.

.DESCRIPTION
    One-shot script:
      1. cd console && npm install (skipped if node_modules exists and unchanged)
      2. npm run build  (tsc + vite + monaco-css verify + precompress + bundle check)
      3. Copy console/dist/* -> src/qwenpaw/console/

.PARAMETER SkipInstall
    Skip npm install if node_modules already exists.

.PARAMETER SkipBuild
    Skip the build step (useful if you just want to re-copy).

.EXAMPLE
    .\build-console.ps1
    .\build-console.ps1 -SkipInstall
    .\build-console.ps1 -SkipBuild
#>
[CmdletBinding()]
param(
    [switch]$SkipInstall,
    [switch]$SkipBuild
)

$ErrorActionPreference = "Stop"
$RepoRoot  = $PSScriptRoot  # the .ps1 lives in C:\QwenPaw\
$ConsoleDir = Join-Path $RepoRoot "console"
$DistDir    = Join-Path $ConsoleDir "dist"
$TargetDir  = Join-Path $RepoRoot "src\qwenpaw\console"

function Write-Step([string]$msg) {
    Write-Host ""
    Write-Host "==> $msg" -ForegroundColor Cyan
}

# ---------------------------------------------------------------------------
# 1. npm install
# ---------------------------------------------------------------------------
if (-not $SkipInstall) {
    Write-Step "npm install"
    Push-Location $ConsoleDir
    try {
        # npm ci when package-lock.json exists (deterministic, faster);
        # fall back to npm install when it does not.
        $prevPref = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        if ((Test-Path (Join-Path $ConsoleDir "node_modules")) -and
            (Test-Path (Join-Path $ConsoleDir "package-lock.json"))) {
            Write-Host "    node_modules exists - npm install (incremental)"
            npm install 2>&1 | Tee-Object -Variable out | Out-Null
        } elseif (Test-Path (Join-Path $ConsoleDir "package-lock.json")) {
            Write-Host "    node_modules missing - npm ci (clean)"
            npm ci 2>&1 | Tee-Object -Variable out | Out-Null
        } else {
            npm install 2>&1 | Tee-Object -Variable out | Out-Null
        }
        $ErrorActionPreference = $prevPref
        if ($LASTEXITCODE -ne 0) { throw "npm install failed (exit $LASTEXITCODE)" }
        Write-Host "    npm install OK" -ForegroundColor Green
    } finally {
        Pop-Location
    }
}

# ---------------------------------------------------------------------------
# 2. npm run build
# ---------------------------------------------------------------------------
if (-not $SkipBuild) {
    Write-Step "npm run build (tsc + vite)"
    Push-Location $ConsoleDir
    try {
        # Raise the Node heap for large projects (avoids OOM during transform)
        $prevNodeOptions = $env:NODE_OPTIONS
        $env:NODE_OPTIONS = "--max-old-space-size=4096"
        $prevPref = $ErrorActionPreference
        $ErrorActionPreference = "Continue"
        try {
            npm run build 2>&1 | Tee-Object -Variable out | Out-Null
            if ($LASTEXITCODE -ne 0) { throw "npm run build failed (exit $LASTEXITCODE)" }
            Write-Host "    build OK" -ForegroundColor Green
        } finally {
            $ErrorActionPreference = $prevPref
            if ($null -ne $prevNodeOptions) {
                $env:NODE_OPTIONS = $prevNodeOptions
            } else {
                Remove-Item Env:NODE_OPTIONS -ErrorAction SilentlyContinue
            }
        }
    } finally {
        Pop-Location
    }
}

# ---------------------------------------------------------------------------
# 3. Copy dist -> src/qwenpaw/console
# ---------------------------------------------------------------------------
Write-Step "Copy build output -> src\qwenpaw\console"
if (-not (Test-Path $DistDir)) {
    Write-Host "    ERROR: $DistDir does not exist. Run without -SkipBuild." -ForegroundColor Red
    exit 1
}
if (Test-Path $TargetDir) {
    Remove-Item $TargetDir -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null
Copy-Item -Recurse -Force (Join-Path $DistDir "*") $TargetDir
Write-Host "    Copied $(Get-ChildItem $TargetDir | Measure-Object | Select-Object -Expand Count) files" -ForegroundColor Green

# ---------------------------------------------------------------------------
# Summary
# ---------------------------------------------------------------------------
Write-Host ""
Write-Host "Build complete. Static dir: $TargetDir" -ForegroundColor Green
if (Test-Path (Join-Path $TargetDir "index.html")) {
    Write-Host "index.html present - ready to serve." -ForegroundColor Green
} else {
    Write-Warning "index.html missing under $TargetDir - check build output."
}
