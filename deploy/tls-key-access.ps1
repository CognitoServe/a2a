# Who can read the private key of this server's certificate (PR-05). Without -Apply it only looks.
#   powershell -NoProfile -File deploy\tls-key-access.ps1            says who can read deploy\tls\server.key
#   powershell -NoProfile -File deploy\tls-key-access.ps1 -Apply     leaves only you and Windows itself (SYSTEM)
# Docker Desktop reads the file as you, so the server keeps working. Exit code 0: private; 1: others can read it.
param([string]$Key = (Join-Path $PSScriptRoot 'tls\server.key'), [switch]$Apply)
$ErrorActionPreference = 'Stop'
$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User
$system = New-Object System.Security.Principal.SecurityIdentifier('S-1-5-18')
if ($Apply) {
  # Only the DACL is written: the file's content and its owner stay as they are.
  $acl = New-Object System.Security.AccessControl.FileSecurity
  $acl.SetAccessRuleProtection($true, $false)
  foreach ($sid in @($me, $system)) { $acl.AddAccessRule((New-Object System.Security.AccessControl.FileSystemAccessRule($sid, 'FullControl', 'Allow'))) }
  [System.IO.File]::SetAccessControl((Resolve-Path -LiteralPath $Key).ProviderPath, $acl)
}
$rules = (Get-Acl -LiteralPath $Key).GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])
$others = @($rules | Where-Object { $_.AccessControlType -eq 'Allow' -and $_.IdentityReference -ne $me -and $_.IdentityReference -ne $system })
if ($others.Count -eq 0) { Write-Output 'Only you and Windows can read the private key.'; exit 0 }
foreach ($rule in $others) {
  try { $name = $rule.IdentityReference.Translate([System.Security.Principal.NTAccount]).Value } catch { $name = $rule.IdentityReference.Value }
  Write-Output "Also has access: $name ($($rule.FileSystemRights))"
}
exit 1
