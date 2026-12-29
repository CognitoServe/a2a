# An upgrade as a person does it: the installer's own window, with every choice left as it is proposed. Own folders only.
#   powershell -File upgrade-by-hand.ps1 <older test installer> <newer test installer> <new folder> [picture]
param([Parameter(Mandatory)][string]$Older, [Parameter(Mandatory)][string]$Newer, [Parameter(Mandatory)][string]$Folder, [string]$Picture)
$ErrorActionPreference = 'Stop'
foreach ($f in $Older, $Newer) { if ((Split-Path $f -Leaf) -notlike 'A2A Test_*') { throw 'needs two test installers' } }
if (Test-Path $Folder) { throw 'needs a new folder' }
Add-Type -ReferencedAssemblies System.Drawing @'
using System; using System.Collections.Generic; using System.Drawing; using System.Runtime.InteropServices; using System.Text;
public static class Win {
  delegate bool Each(IntPtr w, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each e, IntPtr p);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr w, Each e, IntPtr p);
  [DllImport("user32.dll")] static extern int GetWindowThreadProcessId(IntPtr w, out int id);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr w, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr w, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr w);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr w);
  [DllImport("user32.dll")] public static extern int GetWindowLong(IntPtr w, int i);
  [DllImport("user32.dll")] public static extern int SendMessage(IntPtr w, int m, int a, int b);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr w, int m, int a, int b);
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr w, IntPtr dc, uint f);
  struct Box { public int l, t, r, b; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr w, out Box b);
  public static string Text(IntPtr w) { var s = new StringBuilder(1000); GetWindowText(w, s, 1000); return s.ToString(); }
  public static string Class(IntPtr w) { var s = new StringBuilder(100); GetClassName(w, s, 100); return s.ToString(); }
  public static IntPtr[] Windows(int id) { var l = new List<IntPtr>(); EnumWindows((w, p) => { int o; GetWindowThreadProcessId(w, out o); if (o == id && IsWindowVisible(w)) l.Add(w); return true; }, IntPtr.Zero); return l.ToArray(); }
  public static IntPtr[] Children(IntPtr v) { var l = new List<IntPtr>(); EnumChildWindows(v, (w, p) => { l.Add(w); return true; }, IntPtr.Zero); return l.ToArray(); }
  public static void Save(IntPtr w, string file) { Box b; GetWindowRect(w, out b); using (var i = new Bitmap(b.r - b.l, b.b - b.t)) { using (var g = Graphics.FromImage(i)) { var dc = g.GetHdc(); PrintWindow(w, dc, 2); g.ReleaseHdc(dc); } i.Save(file); } }
}
'@
$uninstalls = $false
$Folder = [IO.Path]::GetFullPath($Folder); $program = "$Folder\program"
$own = @{ A2A_DESKTOP_ROOT = "$Folder\a2a"; CLAUDE_CONFIG_DIR = "$Folder\claude"; CODEX_HOME = "$Folder\codex"; A2A_ANTIGRAVITY_DIR = "$Folder\antigravity" }
foreach ($k in $own.Keys) { New-Item -ItemType Directory -Force $own[$k] | Out-Null; Set-Item "env:$k" $own[$k] }
$failed = 0
function Check($name, $ok) { if (-not $ok) { $script:failed++ }; '{0} {1}' -f $(if ($ok) { 'ok  ' } else { 'FAIL' }), $name }
function Invoke-A2A { & "$program\runtime\node\node.exe" "$program\runtime\reporter\dist\src\a2a.js" @args --root $own.A2A_DESKTOP_ROOT | Out-Null }
$settings = "$($own.CLAUDE_CONFIG_DIR)\settings.json"

Start-Process $Older -ArgumentList '/S', "/D=$program" -Wait
Invoke-A2A local-only on; Invoke-A2A start; Invoke-A2A personal on --yes; Invoke-A2A connect --claude --no-autostart --yes
$hooks = Get-Content $settings -Raw; Check 'older version installed and an agent connected' ($hooks -match 'hook\.js')
$key = (Get-FileHash "$($own.A2A_DESKTOP_ROOT)\personal\key.dpapi").Hash

$setup = Start-Process $Newer -PassThru; $seen = $false; $end = (Get-Date).AddSeconds(50)
while (-not $setup.HasExited -and (Get-Date) -lt $end) {
  Start-Sleep -Milliseconds 500
  foreach ($window in [Win]::Windows($setup.Id)) {
    $all = @([Win]::Children($window) | ForEach-Object { [pscustomobject]@{ h = $_; text = [Win]::Text($_); class = [Win]::Class($_); style = [Win]::GetWindowLong($_, -16) } } | Where-Object { [Win]::IsWindowVisible($_.h) })
    $radios = @($all | Where-Object { $_.class -eq 'Button' -and ($_.style -band 15) -in 4, 9 })
    if ($radios.Count -and -not $seen) {
      $seen = $true
      $all | Where-Object { $_.class -eq 'Static' -and $_.text -match 'version' } | ForEach-Object { '     ' + $_.text }
      $radios | ForEach-Object { '     {0} {1}' -f $(if ([Win]::SendMessage($_.h, 0xF0, 0, 0) -eq 1) { '(x)' } else { '( )' }), $_.text }
      if ($Picture) { [Win]::Save($window, $Picture) }
    }
    $next = $all | Where-Object { $_.class -eq 'Button' -and [Win]::IsWindowEnabled($_.h) -and ($_.text -replace '&') -match '^(Next|Install|Uninstall|Finish|Close|OK|Yes)' } | Where-Object { ($_.style -band 15) -le 1 } | Select-Object -First 1
    if ($next) { [void][Win]::PostMessage($window, 0x111, 1, [int]$next.h) } # as the Enter key does
  }
  # Uninstalling first is a program of its own, with a window of its own.
  Get-Process | Where-Object { $_.ProcessName -match '^(Un_|uninstall)' -and $_.Id -ne $setup.Id -and $_.MainWindowTitle -like 'A2A Test*' } | ForEach-Object {
    if (-not $uninstalls) { $uninstalls = $true; '     an uninstaller opened' }
    foreach ($w in [Win]::Windows($_.Id)) { [Win]::Children($w) | Where-Object { [Win]::IsWindowEnabled($_) -and ([Win]::Text($_) -replace '&') -match '^(Next|Uninstall|Close|Finish|OK)$' } | Select-Object -First 1 | ForEach-Object { [void][Win]::PostMessage($_, 0xF5, 0, 0) } }
  }
}
Check 'the installer ended by itself' $setup.HasExited
if (-not $setup.HasExited) { foreach ($w in [Win]::Windows($setup.Id)) { '     still open: ' + [Win]::Text($w) + ' | ' + ((@([Win]::Children($w)) | Where-Object { [Win]::IsWindowVisible($_) } | ForEach-Object { [Win]::Class($_) + ':' + [Win]::Text($_) + $(if (-not [Win]::IsWindowEnabled($_)) { ' (off)' }) }) -join '; ') }; $setup.Kill() }
Start-Sleep 4
$now = if (Test-Path $settings) { Get-Content $settings -Raw } else { '' }
Check 'the agent is still connected, its settings unchanged' ($now -eq $hooks)
Check 'the history key is the same' ((Get-FileHash "$($own.A2A_DESKTOP_ROOT)\personal\key.dpapi").Hash -eq $key)
Check 'the program is the newer version' ((Get-Item "$program\A2ATest.exe").VersionInfo.ProductVersion -eq [regex]::Match($Newer, '_(\d+\.\d+\.\d+)_').Groups[1].Value)
Get-Process A2ATest -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Process "$program\uninstall.exe" -ArgumentList '/S' -Wait
if ($failed) { "$failed FAILED"; exit 1 } else { 'ALL OK' }
