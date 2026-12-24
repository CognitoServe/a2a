# Lists or presses controls of a window by handle, by window messages only: no mouse or keyboard input, so it cannot
# touch any other window. -Handle <hwnd> [-Press <control text substring>] ; without -Handle: windows titled -Title.
param([string]$Title, [long]$Handle, [string]$Press, [string]$Out)
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System; using System.Text; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class N {
  public delegate bool P(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(P f, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr w, P f, IntPtr l);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [DllImport("user32.dll")] public static extern int GetDlgCtrlID(IntPtr h);
  [DllImport("user32.dll")] public static extern IntPtr GetParent(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out R r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint f);
  [StructLayout(LayoutKind.Sequential)] public struct R { public int L, T, Ri, B; }
  public static string Text(IntPtr h) { var s = new StringBuilder(512); GetWindowText(h, s, 512); return s.ToString(); }
  public static string Class(IntPtr h) { var s = new StringBuilder(128); GetClassName(h, s, 128); return s.ToString(); }
  public static List<IntPtr> Top() { var l = new List<IntPtr>(); EnumWindows((h, x) => { l.Add(h); return true; }, IntPtr.Zero); return l; }
  public static List<IntPtr> Kids(IntPtr w) { var l = new List<IntPtr>(); EnumChildWindows(w, (h, x) => { l.Add(h); return true; }, IntPtr.Zero); return l; }
}
'@
if (-not $Handle) { foreach ($h in [N]::Top()) { if ([N]::IsWindowVisible($h) -and [N]::Text($h).Trim() -ceq $Title) { $p = 0; [void][N]::GetWindowThreadProcessId($h, [ref]$p); "$h class=$([N]::Class($h)) pid=$p process=$((Get-Process -Id $p).ProcessName)" } }; return }
$w = [IntPtr]$Handle
if ($Press) {
  $hit = @([N]::Kids($w) | Where-Object { [N]::IsWindowVisible($_) -and [N]::Class($_) -eq 'Button' -and [N]::Text($_).Replace('&','') -like "*$Press*" })
  if ($hit.Count -ne 1) { "$($hit.Count) buttons match: $Press"; exit 1 }
  # BM_CLICK can be ignored while the dialog is not the active window, so push buttons get WM_COMMAND through their parent.
  if ([N]::Text($hit[0]) -match '^Also') { [void][N]::PostMessage($hit[0], 0xF5, [IntPtr]::Zero, [IntPtr]::Zero) }
  else { [void][N]::PostMessage([N]::GetParent($hit[0]), 0x111, [IntPtr][N]::GetDlgCtrlID($hit[0]), $hit[0]) }
  "pressed: $([N]::Text($hit[0]))"; Start-Sleep -Milliseconds 700
}
foreach ($k in [N]::Kids($w)) { if ([N]::IsWindowVisible($k) -and [N]::Text($k)) { "  [$([N]::Class($k))] $([N]::Text($k)) checked=$([N]::SendMessage($k, 0xF0, [IntPtr]::Zero, [IntPtr]::Zero))" } }
if ($Out) { $r = New-Object N+R; [void][N]::GetWindowRect($w, [ref]$r); $b = New-Object System.Drawing.Bitmap ($r.Ri - $r.L), ($r.B - $r.T); $g = [System.Drawing.Graphics]::FromImage($b); $dc = $g.GetHdc(); [void][N]::PrintWindow($w, $dc, 2); $g.ReleaseHdc($dc); $b.Save($Out); "saved $Out" }
