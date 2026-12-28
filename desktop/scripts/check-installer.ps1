# Installs the built installer, compares what arrived with what was built, and uninstalls (docs/PACKAGING.md).
# It replaces an installed A2A, so it is for an empty machine such as the one CI uses, and refuses to run anywhere else.
param([switch]$OnThisMachine)
$ErrorActionPreference = 'Stop'
$tauri = Join-Path $PSScriptRoot '..\src-tauri'
$app = Join-Path $env:LOCALAPPDATA 'A2A'
if (-not $OnThisMachine -or -not $env:CI -or (Test-Path $app) -or (Test-Path (Join-Path $env:USERPROFILE '.a2a'))) {
  throw 'This replaces an installed A2A: run it on an empty machine only.'
}
$version = (Get-Content -Raw (Join-Path $tauri 'tauri.conf.json') | ConvertFrom-Json).version
$setup = Join-Path $tauri "target\release\bundle\nsis\A2A_${version}_x64-setup.exe"
$built = (Resolve-Path (Join-Path $tauri 'runtime')).Path
# Several times: an uninstall that left the program behind was seen once in three runs (EXP-4.70).
for ($round = 1; $round -le 10; $round++) {
  $run = Start-Process -FilePath $setup -ArgumentList '/S' -Wait -PassThru
  if ($run.ExitCode -ne 0) { throw "round ${round}: the installer ended with $($run.ExitCode)" }
  foreach ($file in Get-ChildItem -Recurse -File $built) {
    $there = Join-Path (Join-Path $app 'runtime') $file.FullName.Substring($built.Length + 1)
    if ((Get-FileHash $there).Hash -ne (Get-FileHash $file.FullName).Hash) { throw "$there differs from what was built" }
  }
  $node = Join-Path $app 'runtime\node\node.exe'
  $cli = Join-Path $app 'runtime\reporter\dist\src\a2a.js'
  $status = (& $node $cli status) -join "`n"
  if ($status -notmatch 'Reporter') { throw "the installed program does not answer: $status" }
  $run = Start-Process -FilePath (Join-Path $app 'uninstall.exe') -ArgumentList '/S' -Wait -PassThru
  for ($i = 0; $i -lt 60 -and (Test-Path (Join-Path $app 'A2A.exe')); $i++) { Start-Sleep -Milliseconds 500 }
  if (Test-Path (Join-Path $app 'A2A.exe')) {
    # Which step stopped: everything still there means it gave up before deleting, one file means that file was in use.
    $left = @(Get-ChildItem -Recurse -File $app)
    Write-Output "round ${round}: uninstaller ended with $($run.ExitCode); $($left.Count) files left, such as $(($left | Select-Object -First 5).Name -join ', ')"
    Get-Process | Where-Object { $_.Path -like "$app*" -or $_.Name -like 'Un_*' } | ForEach-Object { Write-Output "running: $($_.Name)" }
    if (Test-Path $node) { & $node $cli remove --yes; Write-Output "remove ended with $LASTEXITCODE" }
    throw 'uninstalling left the program behind'
  }
}
Write-Output "installed, compared and uninstalled $version, $($round - 1) times"
