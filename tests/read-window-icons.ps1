param([int]$AppProcessId, [string]$Destination)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class WindowIcons {
  [DllImport("user32.dll")] public static extern IntPtr SendMessage(IntPtr hWnd, uint msg, IntPtr wParam, IntPtr lParam);
  delegate bool Callback(IntPtr hwnd, IntPtr param);
  [DllImport("user32.dll")] static extern bool EnumWindows(Callback callback, IntPtr param);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder text, int max);
  public static IntPtr MainWindow(uint process) { IntPtr result=IntPtr.Zero; EnumWindows((hwnd,param)=> { uint pid; GetWindowThreadProcessId(hwnd,out pid); if(pid!=process) return true; var cls=new StringBuilder(256); GetClassName(hwnd,cls,256); if(cls.ToString()=="Tauri Window") { result=hwnd; return false; } return true; }, IntPtr.Zero); return result; }
}
'@
$app = Get-Process -Id $AppProcessId
$nativeWindow = [WindowIcons]::MainWindow($app.Id)
$result = @{}
foreach ($kind in @('small', 'big')) {
  $size = if ($kind -eq 'small') { 0 } else { 1 }
  $handle = [WindowIcons]::SendMessage($nativeWindow, 127, [IntPtr]$size, [IntPtr]::Zero)
  if ($handle -eq [IntPtr]::Zero) { throw "Missing $kind window icon" }
  $icon = [System.Drawing.Icon]::FromHandle($handle)
  $bitmap = $icon.ToBitmap()
  $file = "$Destination-$kind.png"
  $bitmap.Save($file, [System.Drawing.Imaging.ImageFormat]::Png)
  $result[$kind] = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
  $bitmap.Dispose()
  $icon.Dispose()
}
$result | ConvertTo-Json -Compress
