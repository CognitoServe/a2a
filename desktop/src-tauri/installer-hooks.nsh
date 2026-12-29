; A2A installer hooks (D-067). Tauri's NSIS template calls these macros.
; - Upgrade: the reporter runs from $INSTDIR\runtime\node\node.exe, so it is stopped before files are replaced and
;   started again (through the app, hidden) afterwards. Hooks keep pointing at the same paths.
; - Uninstall: "a2a.js remove --yes" takes A2A's hooks out of the agents' settings and stops the reporter, so no agent is
;   left calling a deleted program. Personal history and settings stay unless the person ticked "Also delete my A2A
;   data", which adds --delete-data. Updates (/UPDATE) only stop the reporter.
; - Both first ask to close a running A2A (Tauri's own check, moved ahead of these steps): cancelling there must leave
;   everything as it was, not half removed.
; - If the hooks cannot be removed (an unreadable settings file), uninstalling stops unless the person chooses to go on:
;   deleting node.exe under live hooks would leave the agents calling a missing program. Silent uninstalls stop.
; - A program file that something else has open for a moment (a virus scanner, for instance) cannot be deleted. Tauri's
;   uninstaller tries once and says nothing, so afterwards it is tried again for up to 30 seconds (EXP-4.78).
; - A2A_DESKTOP_ROOT (an absolute data folder, for isolated tests) is passed on as --root.

Var A2AStoppedForUpgrade
; Propose updating, not uninstalling, when another version is installed. The function is in nsis/English.nsh.
!define MUI_CUSTOMFUNCTION_GUIINIT A2AProposeUpdate

; Without the files' dates, the same source gives the same installer (docs/PACKAGING.md, "Reproducible").
SetDateSave off

!macro A2A_CLI ARGS
  ReadEnvStr $R9 "A2A_DESKTOP_ROOT"
  ${If} $R9 != ""
    nsExec::Exec '"$INSTDIR\runtime\node\node.exe" "$INSTDIR\runtime\reporter\dist\src\a2a.js" ${ARGS} --root "$R9"'
  ${Else}
    nsExec::Exec '"$INSTDIR\runtime\node\node.exe" "$INSTDIR\runtime\reporter\dist\src\a2a.js" ${ARGS}'
  ${EndIf}
  Pop $R8
!macroend

; The test program must never reach the person's real A2A or agent settings: without its own folders it does nothing.
!macro A2A_ISOLATED_ONLY
  !if "${PRODUCTNAME}" == "A2A Test"
    ReadEnvStr $R9 "A2A_DESKTOP_ROOT"
    ReadEnvStr $R8 "CLAUDE_CONFIG_DIR"
    ${If} $R9 == ""
    ${OrIf} $R8 == ""
      SetErrorLevel 3
      Quit
    ${EndIf}
    ReadEnvStr $R9 "CODEX_HOME"
    ReadEnvStr $R8 "A2A_ANTIGRAVITY_DIR"
    ${If} $R9 == ""
    ${OrIf} $R8 == ""
      SetErrorLevel 3
      Quit
    ${EndIf}
  !endif
!macroend

; Only inside the person's own user folder: most other places let other accounts of the computer change files, and these
; programs run at every sign-in and for every agent (FA-13, D-095). Before anything is stopped or replaced.
!macro A2A_OWN_FOLDER_ONLY
  GetFullPathName $R9 "$INSTDIR"
  StrLen $R8 "$PROFILE\"
  StrCpy $R9 $R9 $R8
  ${If} $R9 != "$PROFILE\"
    SetOutPath "$TEMP" ; a current folder cannot be removed
    RMDir "$INSTDIR" ; just made for this, or left alone when it holds anything
    MessageBox MB_OK|MB_ICONSTOP "A2A was not installed: $INSTDIR is outside your user folder, so other accounts on this computer may be able to change A2A's programs there.$\n$\nPlease start again and keep the suggested folder, or choose one inside $PROFILE." /SD IDOK
    SetErrorLevel 4
    Quit
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro A2A_ISOLATED_ONLY
  !insertmacro A2A_OWN_FOLDER_ONLY
  StrCpy $A2AStoppedForUpgrade 0
  ${If} ${FileExists} "$INSTDIR\runtime\node\node.exe"
    !insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
    ; The stop is for a moment only: hooks keep the events of this time for the new version (D-085). An environment
    ; variable, because the version being replaced may not know it: an unknown option would stop nothing.
    System::Call 'Kernel32::SetEnvironmentVariable(t "A2A_RESTARTING", t "1")i'
    !insertmacro A2A_CLI "stop"
    System::Call 'Kernel32::SetEnvironmentVariable(t "A2A_RESTARTING", p 0)i'
    StrCpy $A2AStoppedForUpgrade 1
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} $A2AStoppedForUpgrade = 1
    ; Monitoring resumes after an upgrade without waiting for the next sign-in.
    Exec '"$INSTDIR\${MAINBINARYNAME}.exe" --hidden'
  ${EndIf}
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro A2A_ISOLATED_ONLY
  !insertmacro CheckIfAppIsRunning "${MAINBINARYNAME}.exe" "${PRODUCTNAME}"
  StrCpy $R8 0
  ${If} $UpdateMode = 1
    !insertmacro A2A_CLI "stop"
  ${ElseIf} $DeleteAppDataCheckboxState = 1
    !insertmacro A2A_CLI "remove --delete-data --yes"
  ${Else}
    !insertmacro A2A_CLI "remove --yes"
  ${EndIf}
  ${If} $UpdateMode <> 1
  ${AndIf} $R8 != 0
    MessageBox MB_YESNO|MB_ICONEXCLAMATION|MB_DEFBUTTON2 "A2A could not take its hooks out of your Claude Code or Codex settings. Your data was kept.$\n$\nIf you continue, those agents may show an error for a program that no longer exists.$\n$\nUninstall anyway?" /SD IDNO IDYES a2a_uninstall_anyway
      Abort "Uninstalling stopped: A2A's hooks are still in your agents' settings."
    a2a_uninstall_anyway:
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $UpdateMode <> 1
    StrCpy $R7 0
    ${While} $R7 < 60
      ${IfNot} ${FileExists} "$INSTDIR\${MAINBINARYNAME}.exe"
      ${AndIfNot} ${FileExists} "$INSTDIR\runtime\node\node.exe"
        ${Break}
      ${EndIf}
      Sleep 500
      Delete "$INSTDIR\${MAINBINARYNAME}.exe"
      Delete "$INSTDIR\runtime\node\node.exe"
      IntOp $R7 $R7 + 1
    ${EndWhile}
    ; Also what an earlier version had there and this one no longer has.
    RMDir /r "$INSTDIR\runtime"
    RMDir "$INSTDIR"
    ${If} $R7 = 60
      MessageBox MB_OK|MB_ICONINFORMATION "A2A is uninstalled and your agents no longer call it, but another program still has one of its files open.$\n$\nYou can delete this folder after a restart: $INSTDIR" /SD IDOK
    ${EndIf}
  ${EndIf}
!macroend
