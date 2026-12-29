# Use the synthetic 816 x 544 pair verified by compare.mjs. Run at 100% DPI.
param([Parameter(Mandatory)][string]$Pairs)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Drawing
if (!('InterferencePreview' -as [type])) {
    Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition @'
using System;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
public static class InterferencePreview {
    [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr window, IntPtr target, uint flags);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out RECT rc);
    [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out RECT rc);
    [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, int flags);
    [StructLayout(LayoutKind.Sequential)] struct RECT {
        public int left,top,right,bottom;
        public int Width { get { return right - left; } }
        public int Height { get { return bottom - top; } }
    }
    public static void MatchBrowserSize(IntPtr window) {
        RECT outer, client;
        if (GetDpiForWindow(window) != 96)
            throw new Exception("Run the Windows comparison at 100% DPI");
        if (!GetWindowRect(window, out outer) || !GetClientRect(window, out client) ||
            !SetWindowPos(window, IntPtr.Zero, 0, 0, 1200 + outer.Width - client.Width,
                          780 + outer.Height - client.Height, 0x16))
            throw new Exception("Cannot resize test window");
    }
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr hwnd, int msg, int w, int l);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr hwnd, int msg, int w, StringBuilder text);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, int msg, int w, int l);
    public static void SaveNewFile(IntPtr edit, IntPtr save, string path) {
        var actual = new StringBuilder(path.Length + 2);
        // The shell can retain the suggested filename after WM_SETTEXT.
        SendMessage(edit, 0xB1, 0, -1); // EM_SETSEL
        foreach (char c in path) SendMessage(edit, 0x102, c, 1); // WM_CHAR
        System.Threading.Thread.Sleep(300);
        SendMessage(edit, 0xD, actual.Capacity, actual);
        if (actual.ToString() != path || System.IO.File.Exists(path))
            throw new Exception("Expected a new file in the test profile");
        // Only the Save button in this file picker. Never answer overwrite prompts.
        if (!PostMessage(save, 0xF5, 0, 0)) throw new Exception("Could not activate Save");
    }
    public static void ShrinkCrop(IntPtr window) {
        // Ten left arrow presses sent only to the editor, without global keyboard input.
        for (int i = 0; i < 10; i++)
            if (!PostMessage(window, 0x100, 0x25, 0x14B0001) ||
                !PostMessage(window, 0x101, 0x25, unchecked((int)0xC14B0001)))
                throw new Exception("Could not send crop keys");
    }
    public static void CheckPng(string reference, string path) {
        using (var expected = new Bitmap(reference))
        using (var copy = new Bitmap(path)) {
            if (copy.RawFormat.Guid != System.Drawing.Imaging.ImageFormat.Png.Guid ||
                copy.Size != expected.Size) throw new Exception("Unexpected PNG format or dimensions: " + copy.Size);
            for (int y = 0; y < expected.Height; ++y)
                for (int x = 0; x < expected.Width; ++x)
                    if (expected.GetPixel(x,y).ToArgb() != copy.GetPixel(x,y).ToArgb())
                        throw new Exception("PNG differs at " + x + ", " + y);
        }
    }
    public static bool Matches(IntPtr window, string path) {
        RECT r;
        if (!GetClientRect(window, out r) || r.Width != 1200 || r.Height != 780)
            throw new Exception("Expected a 1200 x 780 client area at 100% DPI");
        using (var expected = new Bitmap(path))
        using (var frame = new Bitmap(r.Width, r.Height)) {
            if (expected.Width != 816 || expected.Height != 544)
                throw new Exception("Unexpected reference image size");
            using (var g = Graphics.FromImage(frame)) {
                var hdc = g.GetHdc();
                try { if (!PrintWindow(window, hdc, 3)) throw new Exception("PrintWindow failed"); }
                finally { g.ReleaseHdc(hdc); }
            }
            for (int y = 0; y < expected.Height; ++y)
                for (int x = 0; x < expected.Width; ++x)
                    if (expected.GetPixel(x,y).ToArgb() != frame.GetPixel(x+72,y+122).ToArgb())
                        return false;
            return true;
        }
    }
}
'@
}
$uia = [System.Windows.Automation.AutomationElement]
$scope = [System.Windows.Automation.TreeScope]::Descendants
function Find-InterferenceControl([string]$name) {
    $condition = New-Object System.Windows.Automation.PropertyCondition($uia::NameProperty,$name)
    for ($i=0; $i -lt 50; $i++) {
        $element = $uia::FromHandle($proc.MainWindowHandle).FindFirst($scope,$condition)
        if ($element) { return $element }
        Start-Sleep -Milliseconds 100
    }
    throw "Control missing from UI Automation tree: $name"
}
function Invoke-InterferenceControl([string]$name) {
    (Find-InterferenceControl $name).GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
}
function Assert-InterferenceExport([string]$file) {
    $target = Join-Path $profileDir $file
    Invoke-InterferenceControl 'Export'
    Invoke-InterferenceControl 'Save as Copy'
    $owner = New-Object System.Windows.Automation.PropertyCondition($uia::ProcessIdProperty,$proc.Id)
    $children = [System.Windows.Automation.TreeScope]::Children
    $id = New-Object System.Windows.Automation.PropertyCondition($uia::AutomationIdProperty,'FileNameControlHost')
    $button = New-Object System.Windows.Automation.PropertyCondition($uia::AutomationIdProperty,'1')
    for ($i=0; $i -lt 80; $i++) {
        Start-Sleep -Milliseconds 100
        $picker = $uia::RootElement.FindAll($children,$owner) |
            Where-Object { $_.Current.ClassName -eq '#32770' -and $_.FindFirst($scope,$id) } |
            Select-Object -First 1
        if (!$picker) { continue }
        $field = $picker.FindFirst($scope,$id).FindFirst($scope,
            (New-Object System.Windows.Automation.PropertyCondition($uia::ClassNameProperty,'Edit')))
        $save = $picker.FindAll($scope,$button) |
            Where-Object { $_.Current.ClassName -eq 'Button' } | Select-Object -First 1
        if ($field -and $save -and $save.Current.IsEnabled) { break }
    }
    if ($i -eq 80) { throw 'Save dialog controls missing' }
    [InterferencePreview]::SaveNewFile($field.Current.NativeWindowHandle,$save.Current.NativeWindowHandle,$target)
    for ($i=0; $i -lt 80 -and !(Test-Path -LiteralPath $target); $i++) { Start-Sleep -Milliseconds 100 }
    if (!(Test-Path -LiteralPath $target)) { throw "Missing export $target" }
    [InterferencePreview]::CheckPng((Join-Path $inputs $file),$target)
}
function Assert-InterferencePreview([string]$file) {
    $path = Join-Path $inputs $file
    for ($i=0; $i -lt 30; $i++) {
        Start-Sleep -Milliseconds 150
        if ([InterferencePreview]::Matches($proc.MainWindowHandle,$path)) { return }
    }
    throw "Preview differs from $file"
}
$exe = Join-Path $PSScriptRoot '..\..\release\native\Interference.exe'
$inputs = (Resolve-Path -LiteralPath (Join-Path $Pairs 'interference')).ProviderPath
$previous = $env:INTERFERENCE_PROFILE_DIR
$profileDir = Join-Path ([IO.Path]::GetTempPath()) ('InterferenceUI-' + [guid]::NewGuid())
$proc = $null
$completed = $false
try {
    $env:INTERFERENCE_PROFILE_DIR = $profileDir
    $proc = Start-Process -FilePath $exe -WindowStyle Hidden -ArgumentList ('"' + (Join-Path $inputs 'source.png') + '"') -PassThru
    for ($i=0; $i -lt 50; $i++) {
        Start-Sleep -Milliseconds 200
        $proc.Refresh()
        if ($proc.HasExited) { throw "Editor exited during startup ($($proc.ExitCode))" }
        if ($proc.MainWindowHandle -ne [IntPtr]::Zero -and $proc.MainWindowTitle -eq 'Interference') { break }
    }
    if ($i -eq 50) { throw 'Editor window missing' }
    [InterferencePreview]::MatchBrowserSize($proc.MainWindowHandle)
    Invoke-InterferenceControl 'Reset zoom to 100%'
    Assert-InterferencePreview 'source.png'
    (Find-InterferenceControl 'Exposure').GetCurrentPattern([System.Windows.Automation.RangeValuePattern]::Pattern).SetValue(1.0)
    Assert-InterferencePreview 'copy.png'
    Invoke-InterferenceControl 'Undo'
    Assert-InterferencePreview 'source.png'
    Invoke-InterferenceControl 'Redo'
    Assert-InterferencePreview 'copy.png'
    Invoke-InterferenceControl 'Export'
    Invoke-InterferenceControl 'Save'
    $doc = Join-Path $profileDir ((Get-FileHash -LiteralPath (Join-Path $inputs 'source.png')).Hash.ToLowerInvariant() + '.json')
    for ($i=0; $i -lt 50 -and !(Test-Path -LiteralPath $doc); $i++) { Start-Sleep -Milliseconds 100 }
    if ((Get-Content -LiteralPath $doc -Raw | ConvertFrom-Json).edits.tone.exposure -ne 1) { throw 'Saved exposure mismatch' }
    Assert-InterferenceExport 'copy.png'
    Invoke-InterferenceControl 'Crop and transform'
    $toggle = [System.Windows.Automation.TogglePattern]::Pattern
    (Find-InterferenceControl '1:1').GetCurrentPattern($toggle).Toggle()
    $handle = Find-InterferenceControl 'Resize crop bottom right'
    $handle.SetFocus()
    for ($i=0; $i -lt 50 -and !$handle.Current.HasKeyboardFocus; $i++) { Start-Sleep -Milliseconds 100 }
    if (!$handle.Current.HasKeyboardFocus) { throw 'Crop handle did not receive focus' }
    [InterferencePreview]::ShrinkCrop($proc.MainWindowHandle)
    Assert-InterferenceExport 'square.png'
    $completed = $true
} finally {
    $env:INTERFERENCE_PROFILE_DIR = $previous
    try {
        if ($proc -and !$proc.HasExited) {
            $proc.Refresh()
            $null = $proc.CloseMainWindow()
            if (!$proc.WaitForExit(7000)) {
                $proc.Kill()
                throw 'Test instance did not close'
            }
        }
        if ($proc -and $proc.ExitCode -ne 0) { throw "Editor exited with code $($proc.ExitCode)" }
    } catch {
        if ($completed) { throw }
        Write-Warning $_.Exception.Message
    }
}
Write-Output "Original, +1 EV, Undo, Redo, Save and both PNG exports passed. Test profile $profileDir"
