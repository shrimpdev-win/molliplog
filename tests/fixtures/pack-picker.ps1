param([int]$TargetProcessId, [string]$ExpectedExecutablePath, [string]$DialogTitle, [string]$SelectionFile, [string]$ReportFile)
$ErrorActionPreference = 'Stop'
$target = Get-Process -Id $TargetProcessId -ErrorAction Stop
if ([IO.Path]::GetFullPath($target.Path) -ne [IO.Path]::GetFullPath($ExpectedExecutablePath)) { throw 'Unexpected picker process.' }
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class PackPickerProbe {
  delegate bool Visit(IntPtr window, IntPtr parameter);
  [DllImport("user32.dll")] static extern bool EnumWindows(Visit callback, IntPtr parameter);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr owner, Visit callback, IntPtr parameter);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr window);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern IntPtr SendMessage(IntPtr window, uint message, IntPtr first, string second);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int length);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr window);
  [DllImport("user32.dll")] public static extern IntPtr GetWindow(IntPtr window, uint command);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr window, uint message, IntPtr first, IntPtr second);
  public static IntPtr Find(int target, string title) {
    IntPtr found = IntPtr.Zero;
    EnumWindows((window, _) => {
      uint pid; GetWindowThreadProcessId(window, out pid);
      if (pid != target) return true;
      var text = new StringBuilder(512); GetWindowText(window, text, text.Capacity);
      if (text.ToString() != title) return true;
      found = window; return false;
    }, IntPtr.Zero);
    return found;
  }
  public static IntPtr Child(IntPtr owner, int id, string className) {
    IntPtr found = IntPtr.Zero;
    EnumChildWindows(owner, (window, _) => {
      if (GetDlgCtrlID(window) != id) return true;
      var text = new StringBuilder(256); GetClassName(window, text, text.Capacity);
      if (text.ToString() != className) return true;
      found = window; return false;
    }, IntPtr.Zero);
    return found;
  }
}
'@
$dialogWindow = [IntPtr]::Zero
for ($attempt = 0; $attempt -lt 150; $attempt++) {
  $dialogWindow = [PackPickerProbe]::Find($TargetProcessId, $DialogTitle)
  if ($dialogWindow -ne [IntPtr]::Zero) { break }
  Start-Sleep -Milliseconds 100
}
if ($dialogWindow -eq [IntPtr]::Zero) { throw 'Native file dialog was not displayed.' }
$ownerWindow = [PackPickerProbe]::GetWindow($dialogWindow, 4)
[uint32]$ownerProcessId = 0
[PackPickerProbe]::GetWindowThreadProcessId($ownerWindow, [ref]$ownerProcessId) | Out-Null
$visible = [PackPickerProbe]::IsWindowVisible($dialogWindow)
if (-not $visible -or $ownerProcessId -ne $TargetProcessId) { throw 'Picker is not a visible owned dialog.' }
$report = [ordered]@{ title=$DialogTitle; visible=$visible; ownedByApp=($ownerProcessId -eq $TargetProcessId); ownerDisabled=(-not [PackPickerProbe]::IsWindowEnabled($ownerWindow)); foreground=([PackPickerProbe]::GetForegroundWindow() -eq $dialogWindow) }
if ($SelectionFile) {
  $selection = @(Get-Content -LiteralPath $SelectionFile -Raw -Encoding utf8 | ConvertFrom-Json)
  foreach ($selectedPath in $selection) { if (-not (Test-Path -LiteralPath $selectedPath -PathType Leaf)) { throw 'Selected fixture is missing.' } }
  $field = [PackPickerProbe]::Child($dialogWindow, 1148, 'Edit')
  if ($field -eq [IntPtr]::Zero) { throw 'File name control was not found.' }
  $fileNames = ($selection | ForEach-Object { '"' + $_ + '"' }) -join ' '
  [PackPickerProbe]::SendMessage($field, 0x000C, [IntPtr]::Zero, $fileNames) | Out-Null
  $openButton = [PackPickerProbe]::Child($dialogWindow, 1, 'Button')
  if ($openButton -eq [IntPtr]::Zero) { throw 'Open button was not found.' }
  [PackPickerProbe]::PostMessage($openButton, 0x00F5, [IntPtr]::Zero, [IntPtr]::Zero) | Out-Null
  $report.action = 'selected'
  $report.files = $selection.Count
} else {
  if (-not [PackPickerProbe]::PostMessage($dialogWindow, 0x0010, [IntPtr]::Zero, [IntPtr]::Zero)) { throw 'Could not cancel the file dialog.' }
  $report.action = 'cancelled'
}
$report | ConvertTo-Json | Set-Content -LiteralPath $ReportFile -Encoding utf8
$report | ConvertTo-Json
