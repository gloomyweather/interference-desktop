param([string]$Binary,[string]$MakeNsis)
$ErrorActionPreference = 'Stop'
Push-Location (Join-Path $PSScriptRoot '..')
try {
    if (!$Binary) {
        cargo build --release --locked
        if ($LASTEXITCODE) { throw 'Cargo build failed' }
        $target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { 'target' }
        $Binary = Join-Path $target 'release\interference.exe'
    }
    if (!$MakeNsis) {
        $command = Get-Command makensis.exe -ErrorAction SilentlyContinue
        if ($command) { $MakeNsis = $command.Source }
        else { $MakeNsis = Join-Path ([Environment]::GetFolderPath('ProgramFilesX86')) 'NSIS\makensis.exe' }
    }
    if (!(Test-Path -LiteralPath $MakeNsis)) { throw 'Install NSIS 3 or pass -MakeNsis.' }
    $out = New-Item -ItemType Directory -Force -Path '..\release\native'
    $exe = Join-Path $out.FullName 'Interference.exe'
    if ((Resolve-Path -LiteralPath $Binary).Path -ne $exe) {
        Copy-Item -LiteralPath $Binary -Destination $exe
    }
    & $MakeNsis /INPUTCHARSET UTF8 /V2 packaging\installer.nsi
    if ($LASTEXITCODE) { throw 'NSIS build failed' }
    Get-FileHash -LiteralPath $exe,(Join-Path $out.FullName 'Interference-Setup-0.2.0-x64.exe')
} finally { Pop-Location }
