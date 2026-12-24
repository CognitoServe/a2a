# Captures one top-level window (exactly one must match; use -Exact for full titles) to a PNG with PrintWindow (PW_RENDERFULLCONTENT, so WebView2 and
# installer pages render), optionally after clicking (window-relative x,y) or sending keys. For lifecycle screenshots in isolated tests only.
param([Parameter(Mandatory)][string]$Title, [string]$Out, [string]$Keys, [string]$Click, [int]$Wait = 600, [switch]$List, [switch]$Exact)
Add-Type -AssemblyName System.Drawing, System.Windows.Forms
Add-Type @'
using System; using System.Text; using System.Runtime.InteropServices;
public static class W {
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr p);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint f, int x, int y, uint d, IntPtr e);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
}
'@
$found = New-Object System.Collections.Generic.List[IntPtr]
[W]::EnumWindows({ param($h, $p) if ([W]::IsWindowVisible($h)) { $sb = New-Object System.Text.StringBuilder 256; [void][W]::GetWindowText($h, $sb, 256); if (($Exact -and $sb.ToString() -ceq $Title) -or (-not $Exact -and $sb.ToString() -like "*$Title*")) { $found.Add($h) } }; $true }, [IntPtr]::Zero) | Out-Null
if ($List) { foreach ($h in $found) { $sb = New-Object System.Text.StringBuilder 256; [void][W]::GetWindowText($h, $sb, 256); "$h $($sb.ToString())" }; return }
if ($found.Count -ne 1 -and -not $List) { Write-Output "$($found.Count) windows match: $Title (need exactly one)"; exit 1 }
if ($found.Count -eq 0) { Write-Output "no window: $Title"; exit 1 }
$h = $found[0]
if ($Click) { $xy = $Click.Split(','); $r0 = New-Object W+RECT; [void][W]::GetWindowRect($h, [ref]$r0); [void][W]::SetForegroundWindow($h); Start-Sleep -Milliseconds 300; [void][W]::SetCursorPos($r0.L + [int]$xy[0], $r0.T + [int]$xy[1]); [W]::mouse_event(2,0,0,0,[IntPtr]::Zero); [W]::mouse_event(4,0,0,0,[IntPtr]::Zero); Start-Sleep -Milliseconds $Wait }
if ($Keys) { [void][W]::SetForegroundWindow($h); Start-Sleep -Milliseconds 300; [System.Windows.Forms.SendKeys]::SendWait($Keys); Start-Sleep -Milliseconds $Wait }
if ($Out) {
  $r = New-Object W+RECT; [void][W]::GetWindowRect($h, [ref]$r)
  $bmp = New-Object System.Drawing.Bitmap ($r.R - $r.L), ($r.B - $r.T)
  $g = [System.Drawing.Graphics]::FromImage($bmp); $dc = $g.GetHdc(); [void][W]::PrintWindow($h, $dc, 2); $g.ReleaseHdc($dc)
  $bmp.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png); $g.Dispose(); $bmp.Dispose(); "saved $Out"
}
