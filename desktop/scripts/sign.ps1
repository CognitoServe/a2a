# Signs one file; Tauri runs it for A2A.exe, the uninstaller and the installer (tauri.conf.json, signCommand; PR-07).
# Who signs is decided outside the repository, by one of these environment variables:
#   A2A_SIGN_THUMBPRINT  a code signing certificate in this user's store, with its key on a token or in a cloud HSM
#   A2A_SIGN_TOOL        a script that signs the file it is given, for a cloud signing service
# With neither, nothing is signed and the build says so: `npm run verify -- --require-signed` then refuses the release.
param([Parameter(Mandatory = $true)][string]$File)
$ErrorActionPreference = 'Stop'
if ($env:A2A_SIGN_TOOL) {
  & $env:A2A_SIGN_TOOL $File
} elseif ($env:A2A_SIGN_THUMBPRINT) {
  $certificate = Get-Item -LiteralPath "Cert:\CurrentUser\My\$env:A2A_SIGN_THUMBPRINT"
  # The time stamp keeps the signature valid after the certificate has run out.
  $result = Set-AuthenticodeSignature -LiteralPath $File -Certificate $certificate -HashAlgorithm SHA256 -IncludeChain NotRoot -TimestampServer 'http://timestamp.digicert.com'
  if ($result.Status -ne 'Valid') { throw "signing failed: $($result.StatusMessage)" }
} else {
  Write-Output "not signed (no certificate configured): $(Split-Path -Leaf $File)"
  exit 0
}
# A tool that fails quietly must not pass for a signature.
if ((Get-AuthenticodeSignature -LiteralPath $File).Status -eq 'NotSigned') { throw "still unsigned: $(Split-Path -Leaf $File)" }
