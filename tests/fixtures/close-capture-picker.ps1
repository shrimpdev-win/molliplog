param([int]$TargetProcessId, [string]$DialogTitle)
Add-Type @'
using System;
using System.Text;
using System.Runtime.InteropServices;
public static class CloseCapturePicker {
    delegate bool Visit(IntPtr window, IntPtr parameter);
    [DllImport("user32.dll")] static extern bool EnumWindows(Visit callback, IntPtr parameter);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int length);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint message, IntPtr first, IntPtr second);
    public static bool Close(int target, string title) {
        bool closed = false;
        EnumWindows((window, _) => {
            uint pid; GetWindowThreadProcessId(window, out pid);
            if (pid != target) return true;
            var text = new StringBuilder(512); GetWindowText(window, text, text.Capacity);
            if (text.ToString() != title) return true;
            closed = PostMessage(window, 0x0010, IntPtr.Zero, IntPtr.Zero);
            return false;
        }, IntPtr.Zero);
        return closed;
    }
}
'@
for ($attempt = 0; $attempt -lt 100; $attempt++) {
    if ([CloseCapturePicker]::Close($TargetProcessId, $DialogTitle)) { exit 0 }
    Start-Sleep -Milliseconds 100
}
exit 1
