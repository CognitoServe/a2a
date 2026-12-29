# Does uninstalling still remove the program when something (a virus scanner, for instance) has A2A.exe open for a moment?
# For the test installer only (build-test.mjs --installer), with its own folders: an installed A2A is not touched (EXP-4.78).
param([Parameter(Mandatory)][string]$Setup, [Parameter(Mandatory)][string]$Folder, [int]$HoldSeconds = 12)
$ErrorActionPreference = 'Stop'
if ((Split-Path -Leaf $Setup) -notlike 'A2A Test_*') { throw 'For the test installer only.' }
if (Test-Path $Folder) { throw 'The folder must be new.' }
$env:A2A_DESKTOP_ROOT = Join-Path $Folder 'a2a'; $env:CLAUDE_CONFIG_DIR = Join-Path $Folder 'claude'
$env:CODEX_HOME = Join-Path $Folder 'codex'; $env:A2A_ANTIGRAVITY_DIR = Join-Path $Folder 'antigravity'
$env:A2A_DESKTOP_ROOT, $env:CLAUDE_CONFIG_DIR, $env:CODEX_HOME, $env:A2A_ANTIGRAVITY_DIR | ForEach-Object { New-Item -ItemType Directory -Force $_ | Out-Null }
$app = Join-Path $Folder 'program'
$run = Start-Process -FilePath $Setup -ArgumentList '/S', "/D=$app" -Wait -PassThru
if ($run.ExitCode -ne 0) { throw "the installer ended with $($run.ExitCode)" }
$exe = Join-Path $app 'A2ATest.exe'
# Open for reading, as a scanner does, without allowing deletion.
$holder = Start-Job -ArgumentList $exe, $HoldSeconds { param($file, $seconds) $f = [IO.File]::Open($file, 'Open', 'Read', 'Read'); 'open'; Start-Sleep $seconds; $f.Close() }
while (-not ($holder | Receive-Job -Keep)) { Start-Sleep -Milliseconds 100 }
$clock = [Diagnostics.Stopwatch]::StartNew()
Start-Process -FilePath (Join-Path $app 'uninstall.exe') -ArgumentList '/S' -Wait
while ($clock.Elapsed.TotalSeconds -lt $HoldSeconds + 25 -and (Test-Path $app)) { Start-Sleep -Milliseconds 250 }
$left = @(Get-ChildItem -Recurse -File $app -ErrorAction SilentlyContinue)
Write-Output "held for $HoldSeconds s; after $([int]$clock.Elapsed.TotalSeconds) s: $(if (Test-Path $app) { "LEFT: $(($left.Name | Select-Object -First 5) -join ', ') ($($left.Count) files)" } else { 'program folder gone' })"
$holder | Remove-Job -Force
if (Test-Path $app) { exit 1 }
