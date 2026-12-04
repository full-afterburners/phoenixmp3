<#
    Builds the zip for the GitHub Releases page into ..\dist.

        .\build-release.ps1 -Version 1.0

    The zip has everything needed to run (Python, ffmpeg, deno, fpcalc, beets,
    yt-dlp) and none of your own files. It stops if it finds any.
#>
param(
    [string]$Version = "1.0"
)
$ErrorActionPreference = "Stop"

$Pipeline = $PSScriptRoot
$Root     = Split-Path -Parent $Pipeline
$Py       = Join-Path $Pipeline "python\python.exe"

$AppName = (Select-String -Path (Join-Path $Pipeline "core.py") -Pattern '^APP_NAME\s*=\s*"(.+)"').Matches[0].Groups[1].Value
$Safe    = ($AppName -replace '[^\w\- ]', '').Trim()
$ZipName = ($Safe -replace '\s+', '-') + "-v$Version.zip"
Write-Host "Building $AppName v$Version" -ForegroundColor Cyan

foreach ($need in "python\pythonw.exe", "bin\ffmpeg.exe", "bin\ffprobe.exe", "bin\deno.exe",
                  "bin\fpcalc.exe", "libs\beets", "yt-dlp-master\yt_dlp\__main__.py",
                  "models\yamnet.npz", "models\yamnet_class_map.csv", "models\sound_fp.npz") {
    if (-not (Test-Path (Join-Path $Pipeline $need))) { throw "Missing pipeline\$need" }
}

$Dist  = Join-Path $Root "dist"
$Stage = Join-Path $Dist $Safe
if (Test-Path $Stage) { Remove-Item -Recurse -Force $Stage }
New-Item -ItemType Directory -Force (Join-Path $Stage "pipeline") | Out-Null

# phoenixmp3.exe, built with the C# compiler that comes with Windows (.NET Framework 4).
$Csc = Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"
$Exe = Join-Path $Root "$Safe.exe"
& $Csc /nologo /target:winexe /optimize+ "/win32icon:$(Join-Path $Pipeline 'icon.ico')" "/out:$Exe" (Join-Path $Pipeline "launcher.cs")
if ($LASTEXITCODE -ne 0) { throw "Building $Safe.exe failed (csc exit $LASTEXITCODE)" }
Copy-Item $Exe $Stage
# The top folder is just phoenixmp3.exe and (from the first start) music_library; the rest is in pipeline
Copy-Item (Join-Path $Root "README.md") (Join-Path $Stage "pipeline\READ ME.txt")

# Only these files from pipeline\, so nothing personal gets copied.
$Code = "core.py", "squareart.py", "cleantitles.py", "identify.py", "tagnames.py", "tageditor.py", "albums.py", "coverart.py", "dedupe.py", "prunelib.py",
        "writeplaylists.py", "findcopy.py", "fillgenres.py", "genres.txt",
        "mbsearch.py", "findtracks.py", "presettags.py", "servicelinks.py", "spotifylist.py", "applemusiclist.py", "lookagain.py", "missedsongs.py", "genresources.py", "opendata.py", "ytmsearch.py", "make_notices.py", "config.yaml",
        "icon.ico", "README.md",
        # the app window (app.pyw) and its helpers
        "app.pyw", "appdata.py", "appsettings.py", "installdir.py", "genrerules.py", "musicinfo.py", "downloadrun.py",
        "myplaylists.py", "playlistrun.py", "updates.py",
        # the Playlist Builder
        "playlistmap.py", "localplaylists.py", "librarydelete.py", "importfolder.py",
        # the music folder anywhere: moving it, and music put in it by hand (added where it is)
        "librarymove.py", "inplace.py", "cdmatch.py"
foreach ($f in $Code) { Copy-Item (Join-Path $Pipeline $f) (Join-Path $Stage "pipeline") }
# Our own beets plugins (config.yaml's pluginpath)
New-Item -ItemType Directory -Force (Join-Path $Stage "pipeline\beetsplugins") | Out-Null
Copy-Item (Join-Path $Pipeline "beetsplugins\versionguard.py") (Join-Path $Stage "pipeline\beetsplugins")
# The sound_measuring subsystem: its own folder (sound_measuring\README.md), run as python -m sound_measuring.step
New-Item -ItemType Directory -Force (Join-Path $Stage "pipeline\sound_measuring") | Out-Null
Copy-Item (Join-Path $Pipeline "sound_measuring\*.py"), (Join-Path $Pipeline "sound_measuring\README.md") (Join-Path $Stage "pipeline\sound_measuring")
# The window's page: index.html, the sample search data and the bundled font (not the tests).
$UiFiles = "ui\index.html", "ui\demo.json", "ui\fonts\inter-latin-wght-normal.woff2",
           "ui\fonts\inter-latin-ext-wght-normal.woff2", "ui\fonts\OFL.txt"
foreach ($f in $UiFiles) {
    $dest = Join-Path $Stage "pipeline\$f"
    New-Item -ItemType Directory -Force (Split-Path -Parent $dest) | Out-Null
    Copy-Item (Join-Path $Pipeline $f) $dest
}

foreach ($dir in "python", "bin", "libs", "yt-dlp-master", "models") {
    robocopy (Join-Path $Pipeline $dir) (Join-Path $Stage "pipeline\$dir") /E /XD __pycache__ test tests yt_dlp.previous /XF *.pyc *.previous /NFL /NDL /NJH /NJS /NP | Out-Null
    if ($LASTEXITCODE -ge 8) { throw "Copying $dir failed (robocopy exit $LASTEXITCODE)" }
}

& $Py (Join-Path $Pipeline "make_notices.py") (Join-Path $Stage "pipeline\THIRD-PARTY-NOTICES.txt")
# Which release this is, for Preferences > Updates (a working copy has no version.txt and is never told to update)
Set-Content -Path (Join-Path $Stage "pipeline\version.txt") -Value $Version -Encoding ascii

# Check nothing personal made it in.
$personal = "library.db", "downloaded.txt", "unavailable.txt", "replaced.txt", "settings.json", "run-config.yaml",
            "playlists.txt", "playlists-run.json", "findcopy-run.json", "shortcut.txt", "last-run.log", "import.log",
            "my-genres.txt", "my-genres.yaml", "app.log", "app-prefs.json", "findtracks-run.json",
            "search-run.json"
$found = Get-ChildItem -Recurse -File $Stage | Where-Object { $personal -contains $_.Name -or $_.Extension -eq ".lnk" }
if ($found) { throw "Personal files in the build: $($found.FullName -join ', ')" }
$who  = [regex]::Escape($env:USERNAME)
$leak = Get-ChildItem -File $Stage, (Join-Path $Stage "pipeline") |
        Select-String -Pattern "C:\\Users\\$who|C:/Users/$who" -List
if ($leak) { throw "Your user path is in: $($leak.Path -join ', ')" }

$Zip = Join-Path $Dist $ZipName
if (Test-Path $Zip) { Remove-Item $Zip }
tar.exe -a -c -f $Zip -C $Dist $Safe
if ($LASTEXITCODE -ne 0) { throw "Zipping failed (tar exit $LASTEXITCODE)" }

Write-Host ("`nDone: {0} ({1:N0} MB)" -f $Zip, ((Get-Item $Zip).Length / 1MB)) -ForegroundColor Green
