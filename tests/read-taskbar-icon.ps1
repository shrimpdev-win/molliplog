param([string]$Destination, [string]$Label, [string]$AlternateLabel = '')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName System.Drawing
$condition = New-Object System.Windows.Automation.PropertyCondition([System.Windows.Automation.AutomationElement]::ClassNameProperty, 'Shell_TrayWnd')
$taskbar = [System.Windows.Automation.AutomationElement]::RootElement.FindFirst([System.Windows.Automation.TreeScope]::Children, $condition)
$deadline = [DateTime]::UtcNow.AddSeconds(10)
do {
  $items = @($taskbar.FindAll([System.Windows.Automation.TreeScope]::Descendants, [System.Windows.Automation.Condition]::TrueCondition) | Where-Object { $_.Current.ClassName -eq 'Taskbar.TaskListButtonAutomationPeer' -and ($_.Current.Name.StartsWith($Label + ' - ') -or ($AlternateLabel -and $_.Current.Name.StartsWith($AlternateLabel + ' - '))) })
  if ($items.Count -eq 1) { break }
  Start-Sleep -Milliseconds 100
} while ([DateTime]::UtcNow -lt $deadline)
if ($items.Count -ne 1) { throw ('Expected one taskbar group for ' + $Label + '; found ' + $items.Count) }
$rect = $items[0].Current.BoundingRectangle
$bitmap = New-Object System.Drawing.Bitmap(24,24)
$graphics = [System.Drawing.Graphics]::FromImage($bitmap)
$graphics.CopyFromScreen([int]($rect.Left + $rect.Width / 2 - 12), [int]($rect.Top + $rect.Height / 2 - 14), 0, 0, $bitmap.Size)
$bitmap.Save($Destination, [System.Drawing.Imaging.ImageFormat]::Png)
$graphics.Dispose(); $bitmap.Dispose()
(Get-FileHash -LiteralPath $Destination -Algorithm SHA256).Hash
