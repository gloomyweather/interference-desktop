# Run only where there is no previous native installation or shortcut.
$ErrorActionPreference = 'Stop'
$out = Join-Path $PSScriptRoot '..\..\release\native'
$key = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\InterferenceNative'
$link = Join-Path ([Environment]::GetFolderPath('Programs')) 'Interference\Interference.lnk'
$desktop = Join-Path ([Environment]::GetFolderPath('Desktop')) 'Interference.lnk'
foreach ($path in @($key,$link)) {
    if (Test-Path -LiteralPath $path) { throw "Existing registration or shortcut, skipping installer test." }
}
$dir = Join-Path ([IO.Path]::GetTempPath()) ('InterferenceTest-' + [guid]::NewGuid())
$setup = Join-Path $out 'Interference-Setup-0.2.0-x64.exe'
$exe = Join-Path $dir 'Interference.exe'
$remove = Join-Path $dir 'Uninstall.exe'
$proc = $null
try {
    $result = Start-Process -FilePath $setup -ArgumentList "/S /D=$dir" -Wait -WindowStyle Hidden -PassThru
    if ($result.ExitCode -ne 0 -or !(Test-Path -LiteralPath $link) -or (Get-ItemProperty $key).InstallLocation -ne $dir) {
        throw 'Installation or registration failed'
    }
    if ((Get-FileHash $exe).Hash -ne (Get-FileHash (Join-Path $out 'Interference.exe')).Hash) { throw 'Binary mismatch' }
    if ((Get-FileHash (Join-Path $dir 'licenses\THIRD-PARTY-NOTICES.txt')).Hash -ne
        (Get-FileHash (Join-Path $PSScriptRoot '..\THIRD-PARTY-NOTICES.txt')).Hash) { throw 'Notices mismatch' }
    $shortcut = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
    if ($shortcut.TargetPath -ne $exe) { throw 'Unexpected shortcut target' }
    $proc = Start-Process -FilePath $exe -PassThru -WindowStyle Hidden
    for ($i=0; $i -lt 50 -and $proc.MainWindowTitle -ne 'Interference' -and !$proc.HasExited; $i++) {
        Start-Sleep -Milliseconds 200
        $proc.Refresh()
    }
    if ($proc.MainWindowTitle -ne 'Interference' -or !$proc.Responding) { throw "Window not ready. Exit code $($proc.ExitCode)" }
    $copy = Start-Process -FilePath $exe -WindowStyle Hidden -PassThru
    if (!$copy.WaitForExit(5000) -or $copy.ExitCode -ne 0) { throw 'Second instance did not exit' }
    if (!$proc.CloseMainWindow() -or !$proc.WaitForExit(5000) -or $proc.ExitCode -ne 0) { throw 'Shutdown failed' }
    Write-Output 'Installed binary, Start shortcut, registration, launch and single instance passed.'
} finally {
    if ($proc -and !$proc.HasExited) { $proc.Kill(); $proc.WaitForExit() }
    if (Test-Path -LiteralPath $remove) {
        $result = Start-Process -FilePath $remove -ArgumentList '/S' -Wait -PassThru -WindowStyle Hidden
        if ($result.ExitCode -ne 0) { throw 'Uninstall failed' }
    }
}
foreach ($path in @($key,$link,$dir)) {
    if (Test-Path -LiteralPath $path) { throw 'Uninstall left files or registry entries' }
}
Write-Output 'Uninstall passed.'
