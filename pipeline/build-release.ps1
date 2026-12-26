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
$Code = "app.pyw", "addons.py", "core.py", "installdir.py", "make_notices.py", "config.yaml", "genres.txt", "icon.ico", "README.md"
foreach ($f in $Code) { Copy-Item (Join-Path $Pipeline $f) (Join-Path $Stage "pipeline") }
# Our own beets plugins (config.yaml's pluginpath)
New-Item -ItemType Directory -Force (Join-Path $Stage "pipeline\beetsplugins") | Out-Null
Copy-Item (Join-Path $Pipeline "beetsplugins\versionguard.py") (Join-Path $Stage "pipeline\beetsplugins")
# The subsystems: one folder each with its own README, steps run as python -m <folder>.<module>
$Packages = "sound_measuring", "cover_art", "genre_filing", "music_finding", "playlists", "library_management", "song_matching", "app_backend"
foreach ($pkg in $Packages) {
    New-Item -ItemType Directory -Force (Join-Path $Stage "pipeline\$pkg") | Out-Null
    Copy-Item (Join-Path $Pipeline "$pkg\*.py"), (Join-Path $Pipeline "$pkg\README.md") (Join-Path $Stage "pipeline\$pkg")
}
# The window's page: index.html, the sample search data and the bundled font (not the tests)...
$UiFiles = "ui\index.html", "ui\demo.json", "ui\fonts\inter-latin-wght-normal.woff2",
           "ui\fonts\inter-latin-ext-wght-normal.woff2", "ui\fonts\OFL.txt"
foreach ($f in $UiFiles) {
    $dest = Join-Path $Stage "pipeline\$f"
    New-Item -ItemType Directory -Force (Split-Path -Parent $dest) | Out-Null
    Copy-Item (Join-Path $Pipeline $f) $dest
}
# ...and the page's stylesheets and scripts (index.html loads them in its own fixed order).
foreach ($dir in "css", "js") {
    $src = Join-Path $Pipeline "ui\$dir"
    if (Test-Path $src) {
        New-Item -ItemType Directory -Force (Join-Path $Stage "pipeline\ui\$dir") | Out-Null
        Copy-Item (Join-Path $src "*.$dir") (Join-Path $Stage "pipeline\ui\$dir")
    }
}

# Never used by the app: Python's own window toolkit, editor and pip installer, and the small unsigned launcher .exe files
# pip makes (libs\bin). Left out for size, and because antivirus guesses badly about zips full of those.
$Unused = "python\tcl", "python\Lib\tkinter", "python\Lib\idlelib", "python\Lib\turtledemo", "python\Lib\ensurepip", "libs\bin" |
          ForEach-Object { Join-Path $Pipeline $_ }
foreach ($dir in "python", "bin", "libs", "yt-dlp-master", "models") {
    robocopy (Join-Path $Pipeline $dir) (Join-Path $Stage "pipeline\$dir") /E /XD __pycache__ test tests yt_dlp.previous $Unused /XF *.pyc *.previous _tkinter.pyd tcl86t.dll tk86t.dll turtle.py /NFL /NDL /NJH /NJS /NP | Out-Null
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
# Windows' own tar: started from Git Bash, plain tar.exe is Git's, which can't write a zip to C:\
& (Join-Path $env:WINDIR "System32\tar.exe") -a -c -f $Zip -C $Dist $Safe
if ($LASTEXITCODE -ne 0) { throw "Zipping failed (tar exit $LASTEXITCODE)" }

Write-Host ("`nDone: {0} ({1:N0} MB)" -f $Zip, ((Get-Item $Zip).Length / 1MB)) -ForegroundColor Green
