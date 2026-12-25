# Install, upgrade, repair, reinstall and uninstall of the desktop app under its TEST identity ("A2A Test"), in an isolated
# data folder with isolated agent settings. An installed A2A is a different program to Windows and is left alone. No mouse,
# keyboard or shortcuts. PATH holds only Windows folders. Usage: installer.ps1 -Old <0.1.9> -New <0.2.0> -Base <new folder>
# With other versions: -OldVersion and -NewVersion.
param([string]$Old, [string]$New, [string]$Base, [string]$OldVersion = '0.1.9', [string]$NewVersion = '0.2.0')
$app = "$Base\app"; $root = "$Base\root"; $ev = $PSScriptRoot; $settings = "$Base\claude\settings.json"
$node = (Get-Command node).Source
if ((Test-Path $Base) -or (Get-Process A2ATest -ErrorAction SilentlyContinue)) { throw 'use a new folder, with no test app running' }
New-Item -ItemType Directory -Force "$Base\claude", "$Base\codex", "$Base\antigravity" | Out-Null
$env:A2A_DESKTOP_ROOT = $root; $env:A2A_DESKTOP_NO_BROWSER = '1'; $env:CLAUDE_CONFIG_DIR = "$Base\claude"; $env:CODEX_HOME = "$Base\codex"; $env:A2A_ANTIGRAVITY_DIR = "$Base\antigravity"
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--remote-debugging-port=9333'; $env:WEBVIEW2_USER_DATA_FOLDER = "$Base\webview"
$env:PATH = "$env:SystemRoot\System32;$env:SystemRoot;$env:SystemRoot\System32\WindowsPowerShell\v1.0"
$mine = @(Get-Process A2A -ErrorAction SilentlyContinue | ForEach-Object Id)
$passed = 0; $failed = 0
function Check($name, $ok) { if ($ok) { $script:passed++; "PASS  $name" } else { $script:failed++; "FAIL  $name" } }
function Until($seconds, [scriptblock]$test) { for ($i = 0; $i -lt $seconds * 2; $i++) { if (& $test) { return $true }; Start-Sleep -Milliseconds 500 }; $false }
function Page($js) { & $node "$ev\app-cdp.mjs" 'tauri' --eval $js 2>$null }
function Sees($seconds, $text) { Until $seconds { (Page "document.body.innerText.includes('$text')") -eq 'true' } }
function Click($id) { [void](Page "document.getElementById('$id').click()") }
function Ver { (Get-Item "$app\A2ATest.exe" -ErrorAction SilentlyContinue).VersionInfo.ProductVersion }
function Hooks { (Get-Content $settings -Raw -ErrorAction SilentlyContinue) -match 'hook\.js' }
function Rep { @(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like "*$root*" -and $_.CommandLine -match 'reporter-main' }) }
function Invoke-A2ACli { & "$app\runtime\node\node.exe" "$app\runtime\reporter\dist\src\a2a.js" @args --root $root }
function Setup($exe) { $p = Start-Process $exe -ArgumentList '/S', '/NS', "/D=$app" -PassThru; [void]$p.WaitForExit(120000); $p.ExitCode }
function Kept { ((Invoke-A2ACli personal status) -join ' ') -match '1 conversations, 1 turns' }
function Gone { Until 60 { -not (Test-Path "$app\A2ATest.exe") -and -not (Test-Path "$app\runtime\node\node.exe") } }

Check 'no Node.js, npm, Git or Docker on PATH' (-not (Get-Command node, npm, git, docker -ErrorAction SilentlyContinue))
Check 'installs silently' (((Setup $Old) -eq 0) -and ((Ver) -eq $OldVersion))
Start-Process "$app\A2ATest.exe"
Check 'first run opens at the welcome page' (Sees 60 'It only watches.')
Click 'welcome-next'; Click 'local'
Check 'this computer only, without account or internet address' (Sees 90 'Connect your agents')
Check 'no hook before consent' (-not (Hooks))
[void](Page "document.getElementById('personal').click(); document.getElementById('autostart-first').click()"); Click 'agents-next'
Check 'agents and private history after consent' ((Sees 120 'Check that it works') -and (Hooks))
[void](Until 60 { ((Invoke-A2ACli personal status) -join ' ') -cmatch 'Recording\. \d' })
[void](& $node "$ev\synthetic-session.mjs" $app $root 'Installer test')
Check 'a conversation is recorded and the agent shown as reporting' ((Sees 30 'Reporting') -and (Kept))
Click 'check-done'; Check 'setup ends at the home page' (Sees 20 'On this computer only')

Check 'upgrade over the running app' (((Setup $New) -eq 0) -and ((Ver) -eq $NewVersion))
Check 'monitoring resumes by itself' (Until 40 { @(Rep).Count -eq 1 })
Check 'history, hooks and choice survive' ((Until 60 { Kept }) -and (Hooks) -and (Test-Path "$root\reporter\local-only.json"))
$read = "const v=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8')).link,o=new URL(v).origin,h={Authorization:'Bearer '+/[0-9a-f]{64}/.exec(v)[0]};const g=(p)=>fetch(o+p,{headers:h}).then(r=>r.json());g('/api/conversations').then(l=>g('/api/conversations/'+l.conversations[0].session_ref)).then(c=>console.log(c.turns[0].prompt+' '+c.turns[0].response))"
Check 'the conversation written by the old version is readable' (((& $node -e $read "$root\personal\viewer.json") -join ' ') -match 'invoice endpoint.*Added validation')
Start-Process "$app\A2ATest.exe"
Check 'setup is not repeated' ((Sees 60 'On this computer only') -and (Sees 5 'Reporting'))

Start-Process "$app\uninstall.exe" -ArgumentList '/S'
Check 'uninstall removes program, hooks and reporter' ((Gone) -and -not (Hooks) -and @(Rep).Count -eq 0)
Check 'and keeps personal data' (Test-Path "$root\personal\history.db")
Start-Sleep 2; Check 'reinstall' ((Setup $New) -eq 0)
Start-Process "$app\A2ATest.exe"
Check 'finds the kept data and offers to connect the agents again' ((Sees 60 'Not connected') -and (Until 60 { Kept }))

function Wins { @(& "$ev\win-controls.ps1" -Title 'A2A Test Uninstall' | ForEach-Object { [long]($_ -split ' ')[0] }) }
function Win($text) { foreach ($h in @(Wins)) { if ((& "$ev\win-controls.ps1" -Handle $h) -match $text) { return $h } } }
Start-Process "$app\uninstall.exe"; [void](Until 20 { [bool](Win 'Also delete') }); $w = Win 'Also delete'
[void](& "$ev\win-controls.ps1" -Handle $w -Press 'Also delete'); [void](& "$ev\win-controls.ps1" -Handle $w -Press 'Uninstall')
[void](Until 20 { [bool](Win 'is running') }); [void](& "$ev\win-controls.ps1" -Handle (Win 'is running') -Press 'OK')
Check 'uninstall with "Also delete my A2A data" deletes it' ((Gone) -and (Until 20 { -not (Test-Path "$root\personal") -and -not (Test-Path "$root\session-key") }))
Start-Sleep 1; Get-Process | Where-Object { $_.MainWindowTitle -eq 'A2A Test Uninstall' } | Stop-Process -Force

Check 'nothing of the test is left in Windows' (-not (Get-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run').'A2A Test' -and -not (Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall' | Where-Object { (Get-ItemProperty $_.PSPath).DisplayName -eq 'A2A Test' }))
Check 'an installed A2A kept running untouched' (@($mine | Where-Object { -not (Get-Process -Id $_ -ErrorAction SilentlyContinue) }).Count -eq 0)
"$passed of $($passed + $failed) pass"
