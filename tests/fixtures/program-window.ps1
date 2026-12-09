param([Parameter(Mandatory = $true)][string]$ControlFile)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class FixtureFocus {
    [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, IntPtr pid);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll")] static extern bool AttachThreadInput(uint first, uint second, bool attach);
    [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
    public static void Activate(IntPtr window) {
        uint current = GetCurrentThreadId();
        uint foreground = GetWindowThreadProcessId(GetForegroundWindow(), IntPtr.Zero);
        bool attached = foreground != current && AttachThreadInput(current, foreground, true);
        try { SetForegroundWindow(window); }
        finally { if (attached) AttachThreadInput(current, foreground, false); }
    }
}
'@
$form = New-Object System.Windows.Forms.Form
$form.Text = 'Molliplog program tracking test window'
$form.Size = New-Object System.Drawing.Size(320, 140)
$label = New-Object System.Windows.Forms.Label
$label.Text = 'Temporary foreground detection test'
$label.AutoSize = $true
$label.Location = New-Object System.Drawing.Point(20, 35)
$form.Controls.Add($label)
$started = [DateTime]::UtcNow
$script:shown = $false
$timer = New-Object System.Windows.Forms.Timer
$timer.Interval = 100
$timer.Add_Tick({
    if (!$script:shown) {
        $form.Show()
        $form.Activate()
        [FixtureFocus]::Activate($form.Handle)
        $script:shown = $true
        [System.IO.File]::WriteAllText($ControlFile + '.ready', $form.Visible.ToString())
    }
    if (([DateTime]::UtcNow - $started).TotalSeconds -gt 120) { $form.Close(); return }
    if (Test-Path -LiteralPath $ControlFile) {
        $command = [System.IO.File]::ReadAllText($ControlFile)
        if ($command -eq 'hide') { $form.Hide() }
        if ($command -eq 'close') { $form.Close() }
    }
})
$timer.Start()
$form.Add_Shown({ $form.Activate() })
[System.Windows.Forms.Application]::Run($form)
$timer.Dispose()
$form.Dispose()
