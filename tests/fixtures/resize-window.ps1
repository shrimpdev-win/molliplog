param([int]$TargetProcessId, [string]$Direction, [int]$DeltaX, [int]$DeltaY, [int]$CornerInset = 12, [string]$ExpectedExecutablePath)
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class ResizeInput {
 [StructLayout(LayoutKind.Sequential)] public struct Rect { public int Left,Top,Right,Bottom; }
 [StructLayout(LayoutKind.Sequential)] public struct Point { public int X,Y; }
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
 [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] public static extern bool GetCursorPos(out Point point);
 [DllImport("user32.dll")] public static extern IntPtr WindowFromPoint(Point point);
 [DllImport("user32.dll")] public static extern IntPtr GetAncestor(IntPtr hwnd,uint flags);
 [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd,out uint pid);
 [DllImport("user32.dll")] public static extern void mouse_event(uint flags,uint dx,uint dy,uint data,UIntPtr extra);
 [DllImport("user32.dll")] public static extern IntPtr SetThreadDpiAwarenessContext(IntPtr value);
}
'@
[ResizeInput]::SetThreadDpiAwarenessContext([IntPtr](-4)) | Out-Null
$target = Get-Process -Id $TargetProcessId -ErrorAction Stop
if ($ExpectedExecutablePath) {
 if ([IO.Path]::GetFullPath($target.Path) -ne [IO.Path]::GetFullPath($ExpectedExecutablePath)) { throw 'The resize target differs from the verified isolated executable.' }
} elseif ($target.ProcessName -ne 'molliplog' -or $target.Path -notlike '*\target\debug\molliplog.exe') {
 throw 'Only the isolated debug app may be resized without an explicit verified executable.'
}
$bounds = New-Object ResizeInput+Rect
$cursor = New-Object ResizeInput+Point
[ResizeInput]::GetCursorPos([ref]$cursor) | Out-Null
[ResizeInput]::GetWindowRect($target.MainWindowHandle, [ref]$bounds) | Out-Null
[ResizeInput]::SetForegroundWindow($target.MainWindowHandle) | Out-Null
$x = [int](($bounds.Left + $bounds.Right) / 2)
$y = [int](($bounds.Top + $bounds.Bottom) / 2)
if ($Direction -match 'East') { $x = $bounds.Right - $CornerInset }
if ($Direction -match 'West') { $x = $bounds.Left + $CornerInset }
if ($Direction -match 'North') { $y = $bounds.Top + $CornerInset }
if ($Direction -match 'South') { $y = $bounds.Bottom - $CornerInset }
if ($Direction -eq 'East') { $x = $bounds.Right - 4 }
if ($Direction -eq 'West') { $x = $bounds.Left + 4 }
if ($Direction -eq 'North') { $y = $bounds.Top + 4 }
if ($Direction -eq 'South') { $y = $bounds.Bottom - 4 }
try {
 [ResizeInput]::SetCursorPos($x, $y) | Out-Null
 Start-Sleep -Milliseconds 300
 $point = New-Object ResizeInput+Point
 $point.X = $x; $point.Y = $y
 [uint32]$windowPid = 0
 [ResizeInput]::GetWindowThreadProcessId([ResizeInput]::GetAncestor([ResizeInput]::WindowFromPoint($point), 2), [ref]$windowPid) | Out-Null
 if ($windowPid -ne $TargetProcessId) { throw 'The resize point belongs to another window; no mouse press was sent.' }
 [ResizeInput]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
 Start-Sleep -Milliseconds 750
 for ($step = 1; $step -le 12; $step++) {
  [ResizeInput]::SetCursorPos(($x + [int]($DeltaX * $step / 12)), ($y + [int]($DeltaY * $step / 12))) | Out-Null
  Start-Sleep -Milliseconds 40
 }
} finally {
 [ResizeInput]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
 [ResizeInput]::SetCursorPos($cursor.X,$cursor.Y) | Out-Null
}
