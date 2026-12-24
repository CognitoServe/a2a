# Desktop lifecycle test in an isolated data folder and isolated agent settings. No mouse or keyboard input, no shortcuts.
# Results: lifecycle-results.txt; uninstall.ps1 continues from here.
# PATH holds only Windows folders: no Node.js, npm, Git or Docker. Usage: lifecycle.ps1 -Old <0.1.0 setup> -New <0.1.1 setup>
param([string]$Old, [string]$New, [string]$Base = 'D:\A2A-acc2')
$app = "$Base\app"; $root = "$Base\root"; $ev = $PSScriptRoot; $shots = "$ev\..\screenshots"
$nodeForTests = (Get-Command node).Source
if (Test-Path $Base) { throw "$Base exists; use a new folder" }
if (Get-Process A2A -ErrorAction SilentlyContinue) { throw 'A2A is running; not touching it' }
New-Item -ItemType Directory -Force "$Base\claude", "$Base\codex" | Out-Null
$env:A2A_DESKTOP_ROOT = $root; $env:CLAUDE_CONFIG_DIR = "$Base\claude"; $env:CODEX_HOME = "$Base\codex"
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9333'
$env:PATH = "$env:SystemRoot\System32;$env:SystemRoot;$env:SystemRoot\System32\WindowsPowerShell\v1.0"
function Check($name, $ok) { "{0}  {1}" -f $(if ($ok) { 'PASS' } else { 'FAIL' }), $name }
function Rep { @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like "*$root*" -and $_.CommandLine -match 'reporter-main' }) }
function Ver { (Get-Item "$app\A2A.exe" -ErrorAction SilentlyContinue).VersionInfo.ProductVersion }
function Hooks { (Get-Content "$Base\claude\settings.json" -Raw -ErrorAction SilentlyContinue) -match 'hook\.js' }
function Until($seconds, [scriptblock]$test) { for ($i = 0; $i -lt $seconds * 2; $i++) { if (& $test) { return $true }; Start-Sleep -Milliseconds 500 }; $false }
# Evaluates JavaScript in the app window until it returns true.
function UntilPage($seconds, $js) { Until $seconds { (& $nodeForTests "$ev\app-cdp.mjs" 'tauri' --eval $js 2>$null) -eq 'true' } }
function Invoke-A2ACli { & "$app\runtime\node\node.exe" "$app\runtime\reporter\dist\src\a2a.js" @args --root $root }
function Setup($exe) { $p = Start-Process $exe -ArgumentList '/S', '/NS', "/D=$app" -PassThru; [void]$p.WaitForExit(120000); Start-Sleep 3; $p.ExitCode }

Check 'PATH has no node, npm, git or docker' (-not (Get-Command node, npm, git, docker -ErrorAction SilentlyContinue))
Check 'fresh silent install exits 0' ((Setup $Old) -eq 0)
Check 'version 0.1.0 installed' ((Ver) -eq '0.1.0')
Start-Process "$app\A2A.exe"; Check 'the first-run window opens' (UntilPage 60 "!document.getElementById('welcome').hidden")
& $nodeForTests "$ev\app-cdp.mjs" 'tauri' --eval "document.getElementById('autostart-first').checked=false; document.getElementById('local').click(); 'clicked'"
$t = Get-Date; $ready = Until 120 { (Hooks) -and ((Invoke-A2ACli personal status) -join ' ' -cmatch 'Recording\. \d') }
"   setup took $([int]((Get-Date) - $t).TotalSeconds) s"; Check 'first-run setup completes' $ready
Check 'first-run setup through the app window starts monitoring' (@(Rep).Count -eq 1)
Check 'hooks added to the test settings' (Hooks)
& $nodeForTests "$ev\synthetic-session.mjs" $app $root 'Lifecycle test'
Start-Sleep 1; "   $((Invoke-A2ACli personal status) -join ' ')"; "   $((Get-ChildItem "$root\personal" -Name) -join ' ') | $((Get-Content "$root\reporter\counters.json") -join '')"
Check 'conversation recorded' ((Invoke-A2ACli personal status) -join ' ' -match '1 conversations, 1 turns')

'-- upgrade killed halfway'
$p = Start-Process $New -ArgumentList '/S', '/NS', "/D=$app" -PassThru
[void](Until 60 { (Test-Path "$app\A2A.exe") -and (Ver) -eq '0.1.1' }); Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue; Start-Sleep 2
"   state: version=$(Ver) node.exe bytes=$((Get-Item "$app\runtime\node\node.exe" -ErrorAction SilentlyContinue).Length) app=$([bool](Get-Process A2A -ErrorAction SilentlyContinue)) reporter=$(@(Rep).Count)"
Check 'data survives the failed upgrade' ((Test-Path "$root\session-key") -and [bool](Get-ChildItem "$root\personal" -Filter *.db))
Check 'agent hooks still in place, unchanged by the failure' (Hooks)
Check 'running the installer again exits 0' ((Setup $New) -eq 0)
Start-Sleep 3; if (-not (Get-Process A2A -ErrorAction SilentlyContinue)) { '   (app not resumed by itself; starting it)'; Start-Process "$app\A2A.exe" -ArgumentList '--hidden' }
Check 'version 0.1.1 installed' ((Ver) -eq '0.1.1')
$pin = (Get-Content "$ev\..\..\..\..\desktop\node-runtime.json" -Raw | ConvertFrom-Json)
Check "bundled Node.js is the pinned $($pin.version)" ((& "$app\runtime\node\node.exe" --version) -eq $pin.version -and (Get-FileHash "$app\runtime\node\node.exe").Hash -eq $pin.win_x64_node_exe_sha256)
Check 'monitoring resumes' (Until 30 { @(Rep).Count -eq 1 })
Check 'conversation still there' (Until 60 { (Invoke-A2ACli personal status) -join ' ' -match '1 conversations, 1 turns' })
Start-Process "$app\A2A.exe"; [void](UntilPage 60 "!document.getElementById('home').hidden")
& $nodeForTests "$ev\app-cdp.mjs" 'tauri' --eval "document.getElementById('connect').click(); 'clicked'"
Check 'agents connect from the window' (UntilPage 60 "document.getElementById('message').textContent.startsWith('Agents connected') && !document.getElementById('connect').disabled")
& $nodeForTests "$ev\app-cdp.mjs" 'tauri' --shot "$shots\A06-agents-connected.png"
$before = & $nodeForTests "$ev\app-cdp.mjs" 'tauri' --eval "const v=(i)=>!document.getElementById(i).hidden; const b=v('home')&&v('join-later')&&!v('welcome'); document.getElementById('show-join').click(); b"
Check 'a local-only user can open the team form' ($before -eq 'true' -and (UntilPage 60 "document.getElementById('home').hidden && !document.getElementById('welcome').hidden"))
"   installer: $((Get-FileHash $New).Hash.ToLower())"
