$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class IdleSmokeInput {
  [DllImport("user32.dll")]
  public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
}
'@
# A one-pixel round trip produces mouse input without clicking or typing.
[IdleSmokeInput]::mouse_event(1, 1, 0, 0, [UIntPtr]::Zero)
[IdleSmokeInput]::mouse_event(1, [UInt32]::MaxValue, 0, 0, [UIntPtr]::Zero)
