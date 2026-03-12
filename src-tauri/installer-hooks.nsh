!macro NSIS_HOOK_PREINSTALL
  ; Stop default shortcut creation (English name) in install/finish flow.
  StrCpy $NoShortcutMode 1
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Ensure only one desktop shortcut remains (Chinese name).
  Delete "$DESKTOP\${PRODUCTNAME}.lnk"
  Delete "$DESKTOP\BES 超级工具.lnk"
  CreateShortcut "$DESKTOP\BES 超级工具.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "" "$INSTDIR\${MAINBINARYNAME}.exe"
  !insertmacro SetLnkAppUserModelId "$DESKTOP\BES 超级工具.lnk"

  ; Ensure start menu shortcut also keeps Chinese name only.
  !if "${STARTMENUFOLDER}" != ""
    Delete "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
    Delete "$SMPROGRAMS\$AppStartMenuFolder\BES 超级工具.lnk"
    CreateShortcut "$SMPROGRAMS\$AppStartMenuFolder\BES 超级工具.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\$AppStartMenuFolder\BES 超级工具.lnk"
  !else
    Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    Delete "$SMPROGRAMS\BES 超级工具.lnk"
    CreateShortcut "$SMPROGRAMS\BES 超级工具.lnk" "$INSTDIR\${MAINBINARYNAME}.exe" "" "$INSTDIR\${MAINBINARYNAME}.exe"
    !insertmacro SetLnkAppUserModelId "$SMPROGRAMS\BES 超级工具.lnk"
  !endif
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Clean both possible names to avoid leftovers.
  !insertmacro UnpinShortcut "$DESKTOP\${PRODUCTNAME}.lnk"
  Delete "$DESKTOP\${PRODUCTNAME}.lnk"
  !insertmacro UnpinShortcut "$DESKTOP\BES 超级工具.lnk"
  Delete "$DESKTOP\BES 超级工具.lnk"

  !if "${STARTMENUFOLDER}" != ""
    !insertmacro UnpinShortcut "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
    Delete "$SMPROGRAMS\$AppStartMenuFolder\${PRODUCTNAME}.lnk"
    !insertmacro UnpinShortcut "$SMPROGRAMS\$AppStartMenuFolder\BES 超级工具.lnk"
    Delete "$SMPROGRAMS\$AppStartMenuFolder\BES 超级工具.lnk"
  !else
    !insertmacro UnpinShortcut "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    Delete "$SMPROGRAMS\${PRODUCTNAME}.lnk"
    !insertmacro UnpinShortcut "$SMPROGRAMS\BES 超级工具.lnk"
    Delete "$SMPROGRAMS\BES 超级工具.lnk"
  !endif
!macroend
