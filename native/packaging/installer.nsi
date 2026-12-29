Unicode true
RequestExecutionLevel user
!include "MUI2.nsh"
!include "x64.nsh"
!define APP "Interference"
!define UNINSTALL "Software\Microsoft\Windows\CurrentVersion\Uninstall\InterferenceNative"
!define MUI_ICON "..\assets\icon.ico"
!define MUI_UNICON "..\assets\icon.ico"
Name "Interference"
OutFile "..\..\release\native\Interference-Setup-0.2.0-x64.exe"
InstallDir "$LOCALAPPDATA\Programs\InterferenceNative"
SetCompressor /SOLID lzma
VIProductVersion "0.2.0.0"
VIAddVersionKey "ProductName" "Interference"
VIAddVersionKey "FileDescription" "Interference Setup"
VIAddVersionKey "FileVersion" "0.2.0"
VIAddVersionKey "LegalCopyright" "Interference"
!define MUI_ABORTWARNING
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\Interference.exe"
!define MUI_FINISHPAGE_SHOWREADME ""
!define MUI_FINISHPAGE_SHOWREADME_TEXT "$(DesktopLabel)"
!define MUI_FINISHPAGE_SHOWREADME_FUNCTION DesktopShortcut
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"
!insertmacro MUI_LANGUAGE "Russian"
LangString DesktopLabel ${LANG_ENGLISH} "Create a desktop shortcut"
LangString DesktopLabel ${LANG_RUSSIAN} "Создать ярлык на рабочем столе"

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "Windows x64 required."
    Abort
  ${EndIf}
FunctionEnd

Function DesktopShortcut
  IfFileExists "$DESKTOP\Interference.lnk" done
  CreateShortcut "$DESKTOP\Interference.lnk" "$INSTDIR\Interference.exe"
  WriteRegDWORD HKCU "${UNINSTALL}" "DesktopShortcut" 1
done:
FunctionEnd

Section
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  File "..\..\release\native\Interference.exe"
  SetOutPath "$INSTDIR\licenses"
  File "..\..\public\licenses\inter.txt"
  File "..\..\public\licenses\jetbrains-mono.txt"
  File "..\..\public\licenses\lucide.txt"
  File "..\THIRD-PARTY-NOTICES.txt"
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateDirectory "$SMPROGRAMS\Interference"
  CreateShortcut "$SMPROGRAMS\Interference\Interference.lnk" "$INSTDIR\Interference.exe"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayName" "Interference"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayVersion" "0.2.0"
  WriteRegStr HKCU "${UNINSTALL}" "DisplayIcon" "$INSTDIR\Interference.exe"
  WriteRegStr HKCU "${UNINSTALL}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKCU "${UNINSTALL}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  SetShellVarContext current
  Delete "$INSTDIR\Interference.exe"
  IfFileExists "$INSTDIR\Interference.exe" 0 +3
    MessageBox MB_ICONSTOP "Close Interference and retry."
    Abort
  Delete "$INSTDIR\licenses\inter.txt"
  Delete "$INSTDIR\licenses\jetbrains-mono.txt"
  Delete "$INSTDIR\licenses\lucide.txt"
  Delete "$INSTDIR\licenses\THIRD-PARTY-NOTICES.txt"
  RMDir "$INSTDIR\licenses"
  Delete "$INSTDIR\Uninstall.exe"
  Delete "$SMPROGRAMS\Interference\Interference.lnk"
  RMDir "$SMPROGRAMS\Interference"
  ReadRegDWORD $0 HKCU "${UNINSTALL}" "DesktopShortcut"
  ${If} $0 == 1
    Delete "$DESKTOP\Interference.lnk"
  ${EndIf}
  DeleteRegKey HKCU "${UNINSTALL}"
  RMDir "$INSTDIR"
SectionEnd
