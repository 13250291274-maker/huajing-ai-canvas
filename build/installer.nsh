!ifdef BUILD_UNINSTALLER
Function un.restoreFilesChecked
  Exch $R0
  Push $R1
  Push $R2
  Push $R3
  Push $R4
  Push $R5

  StrCpy $R5 "0"
  StrCpy $R3 "$PLUGINSDIR\old-install$R0\*.*"
  ClearErrors
  FindFirst $R1 $R2 $R3
  IfErrors restoreFilesFindFailed

  restoreFilesLoop:
    StrCmp $R2 "" restoreFilesDone
    StrCmp $R2 "." restoreFilesNext
    StrCmp $R2 ".." restoreFilesNext

    IfFileExists "$PLUGINSDIR\old-install$R0\$R2\*.*" restoreFilesDirectory restoreFilesFile

  restoreFilesDirectory:
    ClearErrors
    CreateDirectory "$INSTDIR$R0\$R2"
    IfErrors restoreFilesDirectoryFailed
    Push "$R0\$R2"
    Call un.restoreFilesChecked
    Pop $R5
    StrCmp $R5 "0" restoreFilesNext restoreFilesChildFailed

  restoreFilesFile:
    ClearErrors
    Rename "$PLUGINSDIR\old-install$R0\$R2" "$INSTDIR$R0\$R2"
    IfErrors restoreFilesFileFailed
    Goto restoreFilesNext

  restoreFilesNext:
    FindNext $R1 $R2
    Goto restoreFilesLoop

  restoreFilesDone:
    FindClose $R1
    Goto restoreFilesReturn

  restoreFilesDirectoryFailed:
    StrCpy $R5 "$INSTDIR$R0\$R2"
    Goto restoreFilesFailed

  restoreFilesFileFailed:
    StrCpy $R5 "$PLUGINSDIR\old-install$R0\$R2"
    Goto restoreFilesFailed

  restoreFilesChildFailed:
    Goto restoreFilesFailed

  restoreFilesFailed:
    FindClose $R1
    Goto restoreFilesReturn

  restoreFilesFindFailed:
    StrCpy $R5 "$PLUGINSDIR\old-install$R0"

  restoreFilesReturn:
    StrCpy $R0 $R5
    Pop $R5
    Pop $R4
    Pop $R3
    Pop $R2
    Pop $R1
    Exch $R0
FunctionEnd
!endif

!macro customRemoveFiles
  StrCpy $R8 "0"

  ${if} ${isUpdated}
    ${if} ${FileExists} "$INSTDIR\data\*.*"
      ClearErrors
      GetTempFileName $R9 "$INSTDIR\.."
      IfErrors dataBackupFailed
      Delete "$R9"
      ClearErrors
      Rename "$INSTDIR\data" "$R9"
      IfErrors dataBackupFailed
      StrCpy $R8 "1"
    ${endIf}

    CreateDirectory "$PLUGINSDIR\old-install"
    Push ""
    Call un.atomicRMDir
    Pop $R0

    ${if} $R0 != 0
      DetailPrint "File is busy, aborting: $R0"
      Push ""
      Call un.restoreFilesChecked
      Pop $R0
      ${if} $R0 != "0"
        DetailPrint "Unable to restore previous installation files: $R0"
        ${if} $R8 == "1"
          ClearErrors
          Rename "$R9" "$INSTDIR\data"
          IfErrors dataRestoreFailed
        ${endIf}
        Abort `Can't restore previous installation files. Remaining files are in "$PLUGINSDIR\old-install".`
      ${endIf}
      ${if} $R8 == "1"
        ClearErrors
        Rename "$R9" "$INSTDIR\data"
        IfErrors dataRestoreFailed
      ${endIf}
      Abort `Can't rename "$INSTDIR" to "$PLUGINSDIR\old-install".`
    ${endIf}
  ${else}
    IfFileExists "$INSTDIR\data" uninstallRetentionHasData uninstallRetentionDone

    uninstallRetentionHasData:
      IfFileExists "$INSTDIR.data-retained" uninstallRetentionCollision uninstallRetentionMove

    uninstallRetentionMove:
      ClearErrors
      Rename "$INSTDIR\data" "$INSTDIR.data-retained"
      IfErrors uninstallRetentionMoveFailed
      Goto uninstallRetentionDone

    uninstallRetentionCollision:
      Abort `Can't retain "$INSTDIR\data" because "$INSTDIR.data-retained" already exists.`

    uninstallRetentionMoveFailed:
      Abort `Can't move "$INSTDIR\data" to "$INSTDIR.data-retained".`

    uninstallRetentionDone:
  ${endIf}

  SetOutPath $TEMP
  RMDir /r $INSTDIR

  ${if} $R8 == "1"
    CreateDirectory "$INSTDIR"
    ClearErrors
    Rename "$R9" "$INSTDIR\data"
    IfErrors dataRestoreFailed
  ${endIf}
  Goto dataRemovalComplete

  dataBackupFailed:
    Abort `Can't preserve "$INSTDIR\data" for this upgrade.`

  dataRestoreFailed:
    Abort `Can't restore upgraded app data. It remains at "$R9".`

  dataRemovalComplete:
!macroend

!macro customInstall
  IfFileExists "$INSTDIR.data-retained" installRetentionPresent installRetentionDone

  installRetentionPresent:
    IfFileExists "$INSTDIR\data" installRetentionCollision installRetentionRestore

  installRetentionCollision:
    DetailPrint `Existing app data found; retained data remains at "$INSTDIR.data-retained".`
    Goto installRetentionDone

  installRetentionRestore:
    ClearErrors
    Rename "$INSTDIR.data-retained" "$INSTDIR\data"
    IfErrors installRetentionRestoreFailed
    Goto installRetentionDone

  installRetentionRestoreFailed:
    Abort `Can't restore retained app data from "$INSTDIR.data-retained".`

  installRetentionDone:
  !ifndef DO_NOT_CREATE_DESKTOP_SHORTCUT
    ${ifNot} ${isNoDesktopShortcut}
      ${if} ${FileExists} "$newDesktopLink"
        CreateShortCut "$newDesktopLink" "$appExe" "" "$INSTDIR\uninstallerIcon.ico" 0 "" "" "${APP_DESCRIPTION}"
        WinShell::SetLnkAUMI "$newDesktopLink" "${APP_ID}"
      ${endIf}
    ${endIf}
  !endif
  !ifndef DO_NOT_CREATE_START_MENU_SHORTCUT
    ${if} ${FileExists} "$newStartMenuLink"
      CreateShortCut "$newStartMenuLink" "$appExe" "" "$INSTDIR\uninstallerIcon.ico" 0 "" "" "${APP_DESCRIPTION}"
      WinShell::SetLnkAUMI "$newStartMenuLink" "${APP_ID}"
    ${endIf}
  !endif
  System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
!macroend
