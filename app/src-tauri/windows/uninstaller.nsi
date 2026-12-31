; "Uninstall Magis Desktop.exe": shipped beside the setup program in the release bundle.
; Finds Magis on this computer (installed by the setup .exe or by the .msi) and starts its uninstaller.
; Build: node scripts/make-uninstaller.cjs (run by npm run release).
Unicode true
!define NAME "Magis Desktop"
!define UK "Software\Microsoft\Windows\CurrentVersion\Uninstall"

Name "Uninstall ${NAME}"
Caption "Uninstall ${NAME}"
OutFile "${OUT}"
Icon "${ICON}"
RequestExecutionLevel user
SilentInstall silent
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${NAME}"
VIAddVersionKey "FileDescription" "Uninstall ${NAME}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "Copyright (C) 2026 Magis contributors. MIT License."

; an .msi install: look for its entry by name; it is removed with msiexec /x {product code}
!macro FindMsi ROOT
  StrCpy $1 0
  loop_${ROOT}:
    EnumRegKey $2 ${ROOT} "${UK}" $1
    StrCmp $2 "" done_${ROOT}
    ReadRegStr $3 ${ROOT} "${UK}\$2" "DisplayName"
    StrCmp $3 "${NAME}" 0 next_${ROOT}
    ReadRegDWORD $4 ${ROOT} "${UK}\$2" "WindowsInstaller"
    StrCmp $4 "1" 0 next_${ROOT}
    StrCpy $0 'msiexec.exe /x $2'
    Goto found
  next_${ROOT}:
    IntOp $1 $1 + 1
    Goto loop_${ROOT}
  done_${ROOT}:
!macroend

Section
  SetRegView 64
  StrCpy $0 ""
  ; the setup .exe installs for the current user by default, or for everyone
  ReadRegStr $0 HKCU "${UK}\${NAME}" "UninstallString"
  StrCmp $0 "" 0 found
  ReadRegStr $0 HKLM "${UK}\${NAME}" "UninstallString"
  StrCmp $0 "" 0 found
  !insertmacro FindMsi HKLM
  !insertmacro FindMsi HKCU
  MessageBox MB_OK|MB_ICONINFORMATION "${NAME} isn't installed on this computer, so there's nothing to uninstall."
  Quit
  found:
  ; the uninstaller asks to confirm, and offers to close Magis if it is running
  ClearErrors
  Exec '$0'
  IfErrors 0 +2
    MessageBox MB_OK|MB_ICONEXCLAMATION "Couldn't start the ${NAME} uninstaller. Remove it from Settings > Apps > Installed apps."
SectionEnd
