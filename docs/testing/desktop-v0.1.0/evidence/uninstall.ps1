# Uninstall paths, after lifecycle.ps1 (same isolated folder, A2A installed and running).
param([string]$Base = 'D:\A2A-acc2')
$app = "$Base\app"; $root = "$Base\root"; $ev = $PSScriptRoot; $shots = "$ev\..\screenshots"; $settings = "$Base\claude\settings.json"
$env:A2A_DESKTOP_ROOT = $root; $env:CLAUDE_CONFIG_DIR = "$Base\claude"; $env:CODEX_HOME = "$Base\codex"
if (-not (Test-Path "$app\uninstall.exe") -or -not (Test-Path "$root\session-key")) { throw 'run lifecycle.ps1 first' }
function Check($name, $ok) { "{0}  {1}" -f $(if ($ok) { 'PASS' } else { 'FAIL' }), $name }
function Until($seconds, [scriptblock]$test) { for ($i = 0; $i -lt $seconds * 2; $i++) { if (& $test) { return $true }; Start-Sleep -Milliseconds 500 }; $false }
function Hooks { (Get-Content $settings -Raw -ErrorAction SilentlyContinue) -match 'hook\.js' }
function Wins { @(& "$ev\win-controls.ps1" -Title 'A2A Uninstall' | ForEach-Object { [long]($_ -split ' ')[0] }) }
function Prompt { foreach ($h in @(Wins)) { if ((& "$ev\win-controls.ps1" -Handle $h) -match 'A2A is running\.') { return $h } } }
function Main { foreach ($h in @(Wins)) { if ((& "$ev\win-controls.ps1" -Handle $h) -match 'Also delete') { return $h } } }

'-- agent settings cannot be read (silent uninstall)'
$good = [IO.File]::ReadAllBytes($settings); [IO.File]::WriteAllText($settings, '{ broken')
Start-Process "$app\uninstall.exe" -ArgumentList '/S'; Start-Sleep 2
# The uninstaller continues from a temporary copy started with _?=<folder>: wait until that has ended.
Check 'the silent uninstaller ended by itself' (Until 60 { -not (Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -and ($_.CommandLine.Contains("_?=$app") -or $_.CommandLine.Contains("$app\uninstall.exe")) }) })
Check 'uninstall stopped: app still installed' ((Test-Path "$app\A2A.exe") -and (Test-Path "$app\runtime\node\node.exe"))
Check 'settings file left exactly as it was' ([IO.File]::ReadAllText($settings) -eq '{ broken')
Check 'data kept' (Test-Path "$root\session-key")
[IO.File]::WriteAllBytes($settings, $good)

'-- delete-data ticked, then Cancel at "A2A is running"'
Start-Process "$app\A2A.exe" -ArgumentList '--hidden'; [void](Until 20 { [bool](Get-Process A2A -ErrorAction SilentlyContinue) }); Start-Sleep 1
Start-Process "$app\uninstall.exe"; [void](Until 15 { [bool](Main) }); $m = Main
& "$ev\win-controls.ps1" -Handle $m -Press 'Also delete' -Out "$shots\U01-uninstall-options.png"
& "$ev\win-controls.ps1" -Handle $m -Press 'Uninstall' | Select-Object -First 1
[void](Until 15 { [bool](Prompt) }); $box = Prompt
& "$ev\win-controls.ps1" -Handle $box -Out "$shots\U02-app-running.png"
& "$ev\win-controls.ps1" -Handle $box -Press 'Cancel' | Select-Object -First 1; Start-Sleep 3
Check 'cancelled: data kept' (Test-Path "$root\session-key")
Check 'cancelled: hooks kept' (Hooks)
Check 'cancelled: app still running' ([bool](Get-Process A2A -ErrorAction SilentlyContinue))
Get-Process | Where-Object { $_.ProcessName -match '^Un($|_|inst)' -and $_.MainWindowTitle -match 'A2A' } | Stop-Process -Force; Start-Sleep 1

'-- delete-data ticked, confirmed'
Start-Process "$app\uninstall.exe"; [void](Until 15 { [bool](Main) }); $m = Main
& "$ev\win-controls.ps1" -Handle $m -Press 'Also delete' | Select-Object -First 1
& "$ev\win-controls.ps1" -Handle $m -Press 'Uninstall' | Select-Object -First 1
[void](Until 15 { [bool](Prompt) }); $box = Prompt
& "$ev\win-controls.ps1" -Handle $box -Press 'OK' | Select-Object -First 1
Check 'app folder removed' (Until 60 { -not (Test-Path "$app\A2A.exe") -and -not (Test-Path "$app\runtime\node\node.exe") })
Start-Sleep 3
Check 'hooks removed' (-not (Hooks))
Check 'personal data deleted' (-not (Test-Path "$root\session-key") -and -not (Test-Path "$root\personal") -and -not (Test-Path "$root\reporter"))
Check 'test reporter stopped' (@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like "*$root*" }).Count -eq 0)
Check 'sign-in entry gone' (-not (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run').A2A)
Get-Process | Where-Object { $_.ProcessName -match '^Un($|_|inst)' -and $_.MainWindowTitle -match 'A2A' } | Stop-Process -Force
'-- the real deployment'
Check 'real reporter running' (@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -match 'reporter-main' -and $_.CommandLine -like "*$env:USERPROFILE\.a2a*" }).Count -eq 1)
Check 'real data and hooks present' ((Test-Path "$env:USERPROFILE\.a2a\session-key") -and ((Get-Content "$env:USERPROFILE\.claude\settings.json" -Raw) -match 'reporter/dist/src/hook\.js'))
