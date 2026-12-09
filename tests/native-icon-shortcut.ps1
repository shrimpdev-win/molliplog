param([string]$Mode, [string]$ShortcutPath, [string]$Executable, [string]$Identifier, [string]$WorkingDirectory)
$ErrorActionPreference = 'Stop'
$shortcutShell = New-Object -ComObject WScript.Shell
if ($Mode -eq 'create') {
  if (Test-Path -LiteralPath $ShortcutPath) { throw 'Fixture shortcut already exists' }
  $shortcut = $shortcutShell.CreateShortcut($ShortcutPath)
  $shortcut.TargetPath = $Executable
  $shortcut.Arguments = '--icon-fixture'
  $shortcut.WorkingDirectory = $WorkingDirectory
  $shortcut.IconLocation = $Executable + ',0'
  $shortcut.Save()
  Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
[StructLayout(LayoutKind.Sequential)] public struct FixtureKey { public Guid id; public uint pid; }
[StructLayout(LayoutKind.Explicit,Size=24)] public struct FixtureValue { [FieldOffset(0)] public ushort vt; [FieldOffset(8)] public IntPtr text; }
[ComImport,Guid("886D8EEB-8CF2-4446-8D02-CDBA1DBDCF99"),InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] public interface IFixtureProperties {
 void GetCount(out uint count); void GetAt(uint i,out FixtureKey key); void GetValue(ref FixtureKey key,out FixtureValue value); void SetValue(ref FixtureKey key,ref FixtureValue value); void Commit();
}
public static class FixtureShortcut {
 [DllImport("shell32.dll",CharSet=CharSet.Unicode)] static extern void SHChangeNotify(uint eventId,uint flags,string path,IntPtr unused);
 public static void Tag(string path,string id) {
   var link=Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("00021401-0000-0000-C000-000000000046")));
   var file=(IPersistFile)link; file.Load(path,2);
   var store=(IFixtureProperties)link;
   var key=new FixtureKey { id=new Guid("9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3"),pid=5 };
   var value=new FixtureValue { vt=31,text=Marshal.StringToCoTaskMemUni(id) };
   try { store.SetValue(ref key,ref value); store.Commit(); file.Save(path,true); } finally { Marshal.FreeCoTaskMem(value.text); Marshal.ReleaseComObject(link); }
   SHChangeNotify(2,0x1005,path,IntPtr.Zero); SHChangeNotify(0x08000000,0,null,IntPtr.Zero);
 }
}
'@
  [FixtureShortcut]::Tag($ShortcutPath,$Identifier)
}
$shortcut = $shortcutShell.CreateShortcut($ShortcutPath)
[PSCustomObject]@{Target=$shortcut.TargetPath;Icon=$shortcut.IconLocation;Arguments=$shortcut.Arguments;WorkingDirectory=$shortcut.WorkingDirectory} | ConvertTo-Json -Compress
