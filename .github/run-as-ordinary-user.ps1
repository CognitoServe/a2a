# Runs one command as an ordinary Windows account, on GitHub's throwaway machine only.
#
# A2A is for ordinary accounts: its folders and pipe must belong to exactly the person who runs it, and it refuses
# anything else (docs/EXPERIMENTS.md, EXP-4.70). GitHub runs steps as an administrator, so tests that start the real
# program would be refused there. The check stays as strict as it is; the tests run as the kind of account it is for.
param(
  [Parameter(Mandatory)][string]$Folder,
  [Parameter(Mandatory)][string]$Command,
  [int]$Minutes = 40
)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -ne 'true' -or $env:RUNNER_ENVIRONMENT -ne 'github-hosted') { throw 'This makes a Windows account: only for a machine of GitHub that is thrown away afterwards.' }

$name = 'a2a-tests'
$password = ConvertTo-SecureString ("aA1!" + [guid]::NewGuid().ToString('N')) -AsPlainText -Force # used once, below, and never shown
New-LocalUser -Name $name -Password $password -AccountNeverExpires | Out-Null
Add-LocalGroupMember -SID 'S-1-5-32-545' -Member $name # Users
icacls $env:GITHUB_WORKSPACE /grant "${name}:(OI)(CI)M" /T /C /Q | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'the workspace could not be opened for the account' }

# The process inherits this step's environment (the chosen Node.js and PostgreSQL on the PATH), so the personal folders in it
# are replaced by the account's own. Windows makes the profile when the process starts.
$log = Join-Path $env:GITHUB_WORKSPACE 'as-user.log'
$start = Join-Path $env:GITHUB_WORKSPACE 'as-user.cmd'
Set-Content -LiteralPath $start -Encoding oem -Value @(
  '@echo off'
  "set `"USERNAME=$name`""
  "set `"USERPROFILE=%SystemDrive%\Users\$name`""
  "set `"HOMEPATH=\Users\$name`""
  'set "HOME="'
  'set "APPDATA=%USERPROFILE%\AppData\Roaming"'
  'set "LOCALAPPDATA=%USERPROFILE%\AppData\Local"'
  'set "TEMP=%LOCALAPPDATA%\Temp"'
  'set "TMP=%LOCALAPPDATA%\Temp"'
  'if not exist "%TEMP%" mkdir "%TEMP%" || exit /b 1'
  "cd /d `"$(Join-Path $env:GITHUB_WORKSPACE $Folder)`" || exit /b 1"
  "call $Command > `"$log`" 2>&1"
  'exit /b %errorlevel%'
)
$credential = [pscredential]::new("$env:COMPUTERNAME\$name", $password)
$process = Start-Process -FilePath "$env:SystemRoot\System32\cmd.exe" -ArgumentList '/d', '/c', "`"$start`"" -Credential $credential -LoadUserProfile -WorkingDirectory $env:GITHUB_WORKSPACE -PassThru
$null = $process.Handle # without it the exit code is lost
$ended = $process.WaitForExit($Minutes * 60000)
if (-not $ended) { taskkill /PID $process.Id /T /F | Out-Null }
if (Test-Path -LiteralPath $log) { Get-Content -LiteralPath $log -Encoding utf8 }
if (-not $ended) { throw "not finished after $Minutes minutes" }
Write-Output "ended with $($process.ExitCode), run as an ordinary account"
exit $process.ExitCode
