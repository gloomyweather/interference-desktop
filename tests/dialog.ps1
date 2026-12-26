param([int]$AppId, [string]$FileName)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes
Add-Type @'
using System;
using System.Runtime.InteropServices;
public class DialogControl {
  [DllImport("user32.dll")]
  public static extern bool MoveWindow(IntPtr hwnd, int x, int y, int width, int height, bool repaint);
  [DllImport("user32.dll")]
  public static extern bool ShowWindow(IntPtr hwnd, int command);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr param, string text);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)]
  public static extern IntPtr SendMessage(IntPtr hwnd, uint msg, IntPtr param, IntPtr value);
}
'@
if ($FileName -in 'resize', 'maximize', 'close') {
  $handle = (Get-Process -Id $AppId).MainWindowHandle
  if ($FileName -eq 'resize') { [void][DialogControl]::MoveWindow($handle, 20, 20, 950, 610, $true) }
  elseif ($FileName -eq 'close') { [void][DialogControl]::SendMessage($handle, 16, 0, [IntPtr]::Zero) }
  else { [void][DialogControl]::ShowWindow($handle, 3) }
  exit 0
}
$element = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]
$byProcess = New-Object System.Windows.Automation.PropertyCondition($element::ProcessIdProperty, $AppId)
$byId = New-Object System.Windows.Automation.PropertyCondition($element::ClassNameProperty, 'Edit')
for ($attempt = 0; $attempt -lt 70; $attempt++) {
  foreach ($window in $element::RootElement.FindAll($scope::Children, $byProcess)) {
    $field = $window.FindAll($scope::Descendants, $byId) | Where-Object { $_.Current.AutomationId -in '1148', '1001' } | Select-Object -First 1
    if (!$field) { continue }
    if ($FileName -ne 'cancel') {
      $handle = $field.Current.NativeWindowHandle
      # Use EM_SETSEL and EM_REPLACESEL to notify the Windows 11 filename control.
      [void][DialogControl]::SendMessage($handle, 177, 0, [IntPtr](-1))
      [void][DialogControl]::SendMessage($handle, 194, 1, $FileName)
      if ([DialogControl]::SendMessage($handle, 14, 0, [IntPtr]::Zero).ToInt64() -ne $FileName.Length) {
        throw 'Could not set the file name'
      }
    }
    $id = if ($FileName -eq 'cancel') { '2' } else { '1' }
    $byAction = New-Object System.Windows.Automation.PropertyCondition($element::AutomationIdProperty, $id)
    $button = $window.FindAll($scope::Descendants, $byAction) | Where-Object { $_.Current.ClassName -eq 'Button' } | Select-Object -First 1
    if (!$button) { continue }
    [void][DialogControl]::SendMessage($button.Current.NativeWindowHandle, 245, 0, $null)
    exit 0
  }
  Start-Sleep -Milliseconds 100
}
throw 'Native file dialog did not appear'
