; Extra steps for the GIS Pro setup program (Tauri runs these macros inside its installer).
; Setup also has a "GIS Pro Enterprise" page, after the files are installed: a box to install the
; local portal (the "GIS Pro Enterprise" Start menu shortcut, which runs gis-pro.exe --enterprise)
; and a box for its desktop shortcut. Without the first box, the portal's files are removed again.
; Adds an "Uninstall GIS Pro" shortcut to the Start menu beside the app, and removes it on uninstall.
; Also removes the desktop shortcut: Tauri's own uninstaller only deletes it when the shortcut still
; points at the app it is removing, so a moved or re-made shortcut was left behind.

!include nsDialogs.nsh

!define ENT_LINK "GIS Pro Enterprise.lnk"

; Gives a shortcut GIS Pro Enterprise's own AppUserModelID, the one gis-pro.exe --enterprise sets for itself,
; so its window gets its own green taskbar button instead of joining GIS Pro's. A copy of Tauri's
; SetLnkAppUserModelId (shell.nsh), which always uses GIS Pro's id. Uses and clobbers $0-$5.
!macro EntSetLnkAppId shortcut
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLink} r0 ""
  ${If} $0 P<> 0
    ${IUnknown::QueryInterface} $0 '("${IID_IPersistFile}",.r1)'
    ${If} $1 P<> 0
      Push "${shortcut}"
      ${IPersistFile::Load} $1 '(s, ${STGM_READWRITE})'
      ${IUnknown::QueryInterface} $0 '("${IID_IPropertyStore}",.r2)'
      ${If} $2 P<> 0
        System::Call 'Oleaut32::SysAllocString(w "com.gispro.enterprise") p.r3'
        System::Call '*${SYSSTRUCT_PROPERTYKEY}(${PKEY_AppUserModel_ID})p.r4'
        System::Call '*${SYSSTRUCT_PROPVARIANT}(${VT_BSTR},,&i${NSIS_PTR_SIZE} $3)p.r5'
        ${IPropertyStore::SetValue} $2 '($4,$5)'
        System::Call 'Oleaut32::SysFreeString(p r3)'
        System::Free $4
        System::Free $5
        ${IPropertyStore::Commit} $2 ""
        ${IUnknown::Release} $2 ""
        Push "${shortcut}"
        ${IPersistFile::Save} $1 '(s,1)'
      ${EndIf}
      ${IUnknown::Release} $1 ""
    ${EndIf}
    ${IUnknown::Release} $0 ""
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREFINISHPAGE
  Var EntDialog
  Var EntInstall
  Var EntDesktop
  Var EntWantInstall
  Var EntWantDesktop

  Page custom EnterprisePage EnterprisePageLeave

  Function EnterprisePage
    ${If} $PassiveMode = 1
      Abort
    ${EndIf}
    !insertmacro MUI_HEADER_TEXT "GIS Pro Enterprise" "Your organization's portal, on this computer"
    nsDialogs::Create 1018
    Pop $EntDialog
    ${NSD_CreateLabel} 0 0 100% 30u "GIS Pro Enterprise is the web side of GIS Pro: web maps, stories, dashboards and portfolios, with accounts, roles and teams for working on projects together."
    Pop $0
    ${NSD_CreateCheckbox} 0 38u 100% 12u "&Install GIS Pro Enterprise on this computer"
    Pop $EntInstall
    ${NSD_CreateLabel} 12u 52u 96% 30u "It runs while its window is open and keeps its accounts and content in your user folder, under .gispro\enterprise. It needs Node.js: GIS Pro sets that up the first time if this computer doesn't have it."
    Pop $0
    ${NSD_CreateCheckbox} 12u 86u 96% 12u "Put a GIS Pro Enterprise shortcut on the &desktop"
    Pop $EntDesktop
    ${NSD_SetState} $EntDesktop ${BST_CHECKED}
    EnableWindow $EntDesktop 0
    ${NSD_OnClick} $EntInstall EnterpriseToggle
    ${NSD_CreateLabel} 0 110u 100% 20u "You can add it later by running GIS Pro setup again."
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function EnterpriseToggle
    ${NSD_GetState} $EntInstall $0
    ${If} $0 == ${BST_CHECKED}
      EnableWindow $EntDesktop 1
    ${Else}
      EnableWindow $EntDesktop 0
    ${EndIf}
  FunctionEnd

  Function EnterprisePageLeave
    ; keep the choices in their own variables: EntSetLnkAppId clobbers $0-$5, which once dropped the desktop shortcut
    ${NSD_GetState} $EntInstall $EntWantInstall
    ${NSD_GetState} $EntDesktop $EntWantDesktop
    ${If} $EntWantInstall == ${BST_CHECKED}
      CreateShortcut "$SMPROGRAMS\${ENT_LINK}" "$INSTDIR\${MAINBINARYNAME}.exe" "--enterprise" "$INSTDIR\enterprise\gis-pro-enterprise.ico" 0 SW_SHOWNORMAL "" "GIS Pro Enterprise: your organization's portal, on this computer"
      !insertmacro EntSetLnkAppId "$SMPROGRAMS\${ENT_LINK}"
      ${If} $EntWantDesktop == ${BST_CHECKED}
        CreateShortcut "$DESKTOP\${ENT_LINK}" "$INSTDIR\${MAINBINARYNAME}.exe" "--enterprise" "$INSTDIR\enterprise\gis-pro-enterprise.ico" 0 SW_SHOWNORMAL "" "GIS Pro Enterprise: your organization's portal, on this computer"
        !insertmacro EntSetLnkAppId "$DESKTOP\${ENT_LINK}"
      ${Else}
        Delete "$DESKTOP\${ENT_LINK}"
      ${EndIf}
      ; the purple icon of earlier versions had another name, so Windows has no old picture cached for this one
      Delete "$INSTDIR\enterprise\enterprise.ico"
      System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'  ; SHCNE_ASSOCCHANGED: refresh shortcut icons
    ${Else}
      ; not wanted: take the portal's files and any earlier shortcuts away again
      RMDir /r "$INSTDIR\enterprise"
      Delete "$SMPROGRAMS\${ENT_LINK}"
      Delete "$DESKTOP\${ENT_LINK}"
    ${EndIf}
  FunctionEnd
!macroend

!macro NSIS_HOOK_POSTINSTALL
  CreateShortcut "$SMPROGRAMS\Uninstall ${PRODUCTNAME}.lnk" "$INSTDIR\uninstall.exe" "" "$INSTDIR\uninstall.exe" 0 SW_SHOWNORMAL "" "Remove ${PRODUCTNAME} from this computer"
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  Delete "$SMPROGRAMS\Uninstall ${PRODUCTNAME}.lnk"
  ; an update uninstalls the old version first: keep the shortcuts then
  ${If} $UpdateMode <> 1
    ; this user's desktop, then the shared desktop (an install for everyone puts it there)
    SetShellVarContext current
    Delete "$DESKTOP\${PRODUCTNAME}.lnk"
    Delete "$DESKTOP\${ENT_LINK}"
    Delete "$SMPROGRAMS\${ENT_LINK}"
    SetShellVarContext all
    Delete "$DESKTOP\${PRODUCTNAME}.lnk"
    Delete "$DESKTOP\${ENT_LINK}"
    Delete "$SMPROGRAMS\${ENT_LINK}"
    Delete "$SMPROGRAMS\Uninstall ${PRODUCTNAME}.lnk"
    ; put the context back the way the installer set it up
    !if "${INSTALLMODE}" == "perMachine"
      SetShellVarContext all
    !else if "${INSTALLMODE}" == "both"
      ${If} $MultiUser.InstallMode == "AllUsers"
        SetShellVarContext all
      ${Else}
        SetShellVarContext current
      ${EndIf}
    !else
      SetShellVarContext current
    !endif
  ${EndIf}
!macroend
