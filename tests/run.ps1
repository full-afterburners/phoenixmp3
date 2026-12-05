# Runs the unit tests (and lint) on the bundled Python 3.11, with the same environment the app's
# steps get (core.child_env), plus the dev-only test tools in dev\testlibs (never shipped).
#
#   .\tests\run.ps1                 # unit tests
#   .\tests\run.ps1 -Cov            # unit tests + coverage of the logic modules
#   .\tests\run.ps1 -Lint           # ruff check pipeline
#   .\tests\run.ps1 -Integration    # only the dev\ sandbox suites (slow: network, downloads; never the live library)
#   .\tests\run.ps1 -- -k tagnames  # anything after -- goes to pytest
#
# dev\testlibs holds pytest, pytest-cov and ruff. To (re)create it (needs any Python 3.11 with pip):
#   python -m pip install --no-user --target dev\testlibs --python-version 3.11 --platform win_amd64 `
#       --only-binary=:all: pytest pytest-cov ruff
param([switch]$Cov, [switch]$Lint, [switch]$Integration,[Parameter(ValueFromRemainingArguments = $true)][string[]]$Rest)

$Root = Split-Path -Parent $PSScriptRoot
$Pipeline = Join-Path $Root "pipeline"
$TestLibs = Join-Path $Root "dev\testlibs"
if (-not (Test-Path $TestLibs)) { Write-Error "dev\testlibs is missing: see the top of tests\run.ps1"; exit 2 }

if ($Lint) {
    & (Join-Path $TestLibs "bin\ruff.exe") check $Pipeline @Rest
    exit $LASTEXITCODE
}

$env:PATH = "$Pipeline\bin;$env:PATH"
$env:PYTHONPATH = "$Pipeline\libs;$TestLibs"   # the app's libraries win over the test tools' copies
$env:PYTHONNOUSERSITE = "1"
$env:PYTHONUTF8 = "1"; $env:PYTHONIOENCODING = "utf-8"
$env:BEETSDIR = $Pipeline
$env:FPCALC = "$Pipeline\bin\fpcalc.exe"

$CovArgs = @()
if ($Cov) {
    $CovArgs = "--cov=addons", "--cov=versionguard", "--cov=song_matching.tagnames", "--cov=song_matching.cleantitles", "--cov=music_finding.servicelinks",
               "--cov=music_finding.spotifylist", "--cov=music_finding.applemusiclist", "--cov=sound_measuring.basic", "--cov=sound_measuring.listen", "--cov=sound_measuring.stream", "--cov=sound_measuring.tags", "--cov=sound_measuring.table", "--cov=sound_measuring.playlist", "--cov-report=term-missing",
               "--cov-fail-under=85"   # these logic modules together (87% on 2026-12-01; the rest is network/beets)
}
if ($Integration) { $CovArgs = @("-m", "integration", "-v") }
Push-Location $Root
try {
    & (Join-Path $Pipeline "python\python.exe") -m pytest tests @CovArgs @Rest
    exit $LASTEXITCODE
} finally { Pop-Location }
