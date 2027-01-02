# Added to electron-builder's Windows installer: whatever disk or folder is chosen, the app gets its own
# HieriesCode folder inside it. The uninstaller deletes the whole install folder, so it must never be shared.

!ifndef BUILD_UNINSTALLER
  # Browse adds the last part of this path to the chosen folder: F:\ becomes F:\HieriesCode.
  # The starting folder itself is set later, by electron-builder.
  InstallDir "$LOCALAPPDATA\Programs\${APP_FILENAME}"

  # Otherwise Install stays greyed out when someone types F:\. useOwnFolder adds the folder.
  AllowRootDirInstall true

  # Runs when Install is pressed, in place of electron-builder's instFilesPre, which accepts any path with
  # the app's name somewhere in it, such as "F:\HieriesCode projects".
  !macro customPageAfterChangeDir
    !undef MUI_PAGE_CUSTOMFUNCTION_PRE
    !define MUI_PAGE_CUSTOMFUNCTION_PRE useOwnFolder

    Function useOwnFolder
      # An update stays where the app already is.
      ${If} $INSTDIR != $perUserInstallationFolder
      ${AndIf} $INSTDIR != $perMachineInstallationFolder
        ${Do}
          StrCpy $0 $INSTDIR 1 -1
          ${If} $0 != "\"
            ${Break}
          ${EndIf}
          StrCpy $INSTDIR $INSTDIR -1
        ${Loop}
        ${GetFileName} $INSTDIR $0
        ${If} $0 == "${APP_FILENAME}"
          ${GetParent} $INSTDIR $INSTDIR
        ${EndIf}
        StrCpy $INSTDIR "$INSTDIR\${APP_FILENAME}"
      ${EndIf}
      Call instFilesPre
    FunctionEnd
  !macroend

  # electron-builder's .onInit has just created the InstallDir folder. Remove it again if it is empty.
  !macro preInit
    SetOutPath "$TEMP"
    RMDir "$INSTDIR"
    ClearErrors
  !macroend
!endif
