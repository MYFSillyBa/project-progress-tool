Unicode true
Name "进度工作台"
RequestExecutionLevel user
SetCompressor /SOLID lzma
AllowSkipFiles off
BrandingText "进度工作台"
VIProductVersion "${PRODUCT_VERSION_FULL}"

!include "MUI2.nsh"
!include "x64.nsh"
!include "WinVer.nsh"
!include "FileFunc.nsh"
!include "WordFunc.nsh"
!include "nsDialogs.nsh"

!define APP_FILE "进度工作台.exe"
!define UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ProgressDesk"
!define RUNTIME_KEY "Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}"

!ifdef QA_BUILD
  OutFile "bin\ProgressDesk-InstallerQA.exe"
  !define DATA_PARENT "$INSTDIR"
  !define DESKTOP_LINK "$INSTDIR\进度工作台.lnk"
!else
  OutFile "dist\进度工作台-安装包.exe"
  !define DATA_PARENT "$LOCALAPPDATA\ProgressDesk"
  !define DESKTOP_LINK "$DESKTOP\进度工作台.lnk"
!endif
!define DATA_DIR "${DATA_PARENT}\Data"

Var UpdatePid
Var UpdateWorkspace
Var PortableUpdate
Var RestartAfterUpdate
Var UpdatedFromOlderVersion
Var CreateDesktopLink
Var DesktopLinkCheckbox

!define DEFAULT_APP_DIR "$LOCALAPPDATA\Programs\ProgressDesk"
InstallDir "${DEFAULT_APP_DIR}"
!ifndef QA_BUILD
  InstallDirRegKey HKCU "${UNINSTALL_KEY}" "InstallLocation"
  Var InstalledDir
!endif
!define MUI_ICON "App.ico"
!define MUI_UNICON "App.ico"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_FILE}"
!define MUI_FINISHPAGE_RUN_TEXT "打开进度工作台"

!insertmacro MUI_PAGE_WELCOME
!define MUI_DIRECTORYPAGE_TEXT_TOP "点击「浏览」选择程序安装目录。项目数据保存在当前用户的应用数据目录。"
!ifndef QA_BUILD
  !define MUI_PAGE_CUSTOMFUNCTION_SHOW ShowInstallDirectory
  !define MUI_PAGE_CUSTOMFUNCTION_LEAVE CheckInstallDirectory
!endif
!insertmacro MUI_PAGE_DIRECTORY
Page custom DesktopLinkPage DesktopLinkPageLeave
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "ProductName" "进度工作台"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "FileDescription" "进度工作台安装程序"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "ProductVersion" "${PRODUCT_VERSION}"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "FileVersion" "${PRODUCT_VERSION}"
VIAddVersionKey /LANG=${LANG_SIMPCHINESE} "LegalCopyright" " "

Function .onInit
  StrCpy $CreateDesktopLink ${BST_CHECKED}
  ${IfNot} ${AtLeastWin10}
  ${OrIfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "需要 64 位 Windows 10 或 Windows 11。" /SD IDOK
    SetErrorLevel 1
    Abort
  ${EndIf}
  IfSilent 0 normal_init
  ${GetParameters} $0
  ${GetOptions} "$0" "/UPDATEPID=" $UpdatePid
  StrCmp $UpdatePid "" normal_init
  ${GetOptions} "$0" "/WORKSPACE=" $UpdateWorkspace
  IfFileExists "$INSTDIR\${APP_FILE}" 0 bad_update
  IfFileExists "$UpdateWorkspace\projects\default\project_tasks.json" 0 bad_update
  IfFileExists "$INSTDIR\ProgressDesk.installed" +2
    StrCpy $PortableUpdate "1"
  Call WaitForPreviousApp
  StrCpy $RestartAfterUpdate "1"
  StrCpy $CreateDesktopLink ${BST_UNCHECKED}
normal_init:
!ifndef QA_BUILD
  ReadRegStr $0 HKCU "${UNINSTALL_KEY}" "InstallLocation"
  StrCmp $0 "" done
  GetFullPathName $0 "$0"
  IfFileExists "$0\${APP_FILE}" installed
  GetFullPathName $1 "$INSTDIR"
  StrCmp $0 $1 0 done
  StrCpy $INSTDIR "${DEFAULT_APP_DIR}"
  Goto done
installed:
  StrCpy $InstalledDir "$0"
done:
!endif
  Return
bad_update:
  SetErrorLevel 1
  Abort
FunctionEnd

Function DesktopLinkPage
  !insertmacro MUI_HEADER_TEXT "快捷方式" "请选择是否在桌面创建快捷方式。"
  nsDialogs::Create 1018
  Pop $0
  StrCmp $0 error 0 +2
    Abort
  ${NSD_CreateCheckbox} 0 10u 100% 14u "创建桌面快捷方式"
  Pop $DesktopLinkCheckbox
  ${NSD_SetState} $DesktopLinkCheckbox $CreateDesktopLink
  nsDialogs::Show
FunctionEnd

Function DesktopLinkPageLeave
  ${NSD_GetState} $DesktopLinkCheckbox $CreateDesktopLink
FunctionEnd

Function WaitForPreviousApp
  ; SYNCHRONIZE 权限即可等待上一版进程退出。
  System::Call 'kernel32::OpenProcess(i 0x00100000, i 0, i $UpdatePid)p.r0 ?e'
  Pop $1
  StrCmp $0 0 no_handle
  System::Call 'kernel32::WaitForSingleObject(p r0, i 30000)i.r1'
  System::Call 'kernel32::CloseHandle(p r0)'
  StrCmp $1 0 done wait_failed
no_handle:
  ; ERROR_INVALID_PARAMETER 表示进程已退出，PID 不再有效。
  StrCmp $1 87 done
wait_failed:
  SetErrorLevel 1
  Abort
done:
FunctionEnd

Function .onInstSuccess
  StrCmp $UpdatedFromOlderVersion "1" 0 restart
  ClearErrors
  FileOpen $0 "$INSTDIR\ProgressDesk.updated" w
  IfErrors restart
  FileWrite $0 "${PRODUCT_VERSION_FULL}"
  FileClose $0
restart:
  ClearErrors
  StrCmp $RestartAfterUpdate "1" 0 done
  StrCmp $UpdatedFromOlderVersion "1" 0 reopen
  Exec '"$INSTDIR\${APP_FILE}" --workspace "$UpdateWorkspace" --update-complete'
  Goto done
reopen:
  Exec '"$INSTDIR\${APP_FILE}" --workspace "$UpdateWorkspace"'
done:
FunctionEnd

Function .onInstFailed
  StrCmp $RestartAfterUpdate "1" 0 done
  IfFileExists "$INSTDIR\${APP_FILE}" 0 done
  Exec '"$INSTDIR\${APP_FILE}" --workspace "$UpdateWorkspace" --skip-update-once'
done:
FunctionEnd

!ifndef QA_BUILD
Function ShowInstallDirectory
  ${If} $InstalledDir != ""
    !insertmacro MUI_HEADER_TEXT "选择安装位置" "已找到现有安装，可使用原路径覆盖安装。"
  ${EndIf}
FunctionEnd

Function CheckInstallDirectory
  StrCmp $InstalledDir "" done
  IfFileExists "$InstalledDir\${APP_FILE}" 0 done
  GetFullPathName $0 "$INSTDIR"
  StrCmp $InstalledDir $0 done
  MessageBox MB_ICONINFORMATION "现有安装位于：$\r$\n$InstalledDir$\r$\n$\r$\n如需更换目录，请先从 Windows 的「已安装的应用」卸载。任务和设置会保留。" /SD IDOK
  Abort
done:
FunctionEnd
!endif

Function FindWebViewRuntime
  ReadRegStr $0 HKCU "${RUNTIME_KEY}" "pv"
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    ReadRegStr $0 HKLM "${RUNTIME_KEY}" "pv"
  ${EndIf}
FunctionEnd

Function InstallWebViewRuntime
  Call FindWebViewRuntime
  ${If} $0 != ""
  ${AndIf} $0 != "0.0.0.0"
    Return
  ${EndIf}
  DetailPrint "正在安装 Microsoft Edge WebView2 Runtime…"
  InitPluginsDir
  SetOutPath "$PLUGINSDIR"
  File "deps\MicrosoftEdgeWebview2Setup.exe"
  ExecWait '"$PLUGINSDIR\MicrosoftEdgeWebview2Setup.exe" /silent /install'
  Call FindWebViewRuntime
  ${If} $0 == ""
  ${OrIf} $0 == "0.0.0.0"
    SetErrorLevel 1
    MessageBox MB_ICONSTOP "WebView2 Runtime 安装失败，请确认网络连接后重试。" /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

Function ImportPortableData
  IfFileExists "${DATA_DIR}\." done
  ${GetParameters} $0
  ${GetOptions} "$0" "/IMPORTDATA=" $0
  StrCmp $0 "" check_portable
  IfFileExists "$0\projects\default\project_tasks.json" found
check_portable:
  GetFullPathName $0 "$EXEDIR\..\data"
  IfFileExists "$0\projects\default\project_tasks.json" found
  GetFullPathName $0 "$EXEDIR\data"
  IfFileExists "$0\projects\default\project_tasks.json" found done
found:
  CreateDirectory "${DATA_PARENT}"
  ClearErrors
  GetTempFileName $1 "${DATA_PARENT}"
  IfErrors failed
  Delete "$1"
  ClearErrors
  CreateDirectory "$1"
  IfErrors failed
  CopyFiles /SILENT "$0" "$1"
  IfErrors failed
  ${GetFileName} "$0" $2
  IfFileExists "$1\$2\projects\default\project_tasks.json" 0 failed
  ClearErrors
  Rename "$1\$2" "${DATA_DIR}"
  IfErrors failed
  RMDir "$1"
  DetailPrint "已导入便携版项目数据。"
  Goto done
failed:
  MessageBox MB_ICONEXCLAMATION "自动导入任务数据失败。原数据仍在 $0，可稍后从原数据目录复制。" /SD IDOK
done:
FunctionEnd

Section "进度工作台"
!ifndef QA_BUILD
  ${If} $PortableUpdate != "1"
    IfSilent 0 +2
      Call CheckInstallDirectory
  ${EndIf}
!endif
  IfFileExists "$INSTDIR\${APP_FILE}" 0 version_checked
  ${GetFileVersion} "$INSTDIR\${APP_FILE}" $0
  StrCmp $0 "" version_checked
  ${VersionCompare} "${PRODUCT_VERSION_FULL}" "$0" $1
  StrCmp $1 "1" 0 version_checked
  StrCpy $UpdatedFromOlderVersion "1"
version_checked:
  ClearErrors
  Call InstallWebViewRuntime
  SetOutPath "$INSTDIR"
  File "dist\${APP_FILE}"
  File "dist\Microsoft.Web.WebView2.Core.dll"
  File "dist\Microsoft.Web.WebView2.Wpf.dll"
  File "dist\WebView2Loader.dll"
  File "dist\WebView2-LICENSE.txt"
  File "dist\WebView2-NOTICE.txt"
  ${If} $PortableUpdate == "1"
    Return
  ${EndIf}
  FileOpen $0 "$INSTDIR\ProgressDesk.installed" w
  FileClose $0
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  Call ImportPortableData
  ${If} $CreateDesktopLink == ${BST_CHECKED}
    CreateShortcut "${DESKTOP_LINK}" "$INSTDIR\${APP_FILE}"
  ${EndIf}
!ifndef QA_BUILD
  CreateShortcut "$SMPROGRAMS\进度工作台.lnk" "$INSTDIR\${APP_FILE}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayName" "进度工作台"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayVersion" "${PRODUCT_VERSION}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "DisplayIcon" "$INSTDIR\${APP_FILE}"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINSTALL_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINSTALL_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINSTALL_KEY}" "NoRepair" 1
!endif
SectionEnd

Section "Uninstall"
!ifndef QA_BUILD
  Delete "$SMPROGRAMS\进度工作台.lnk"
  DeleteRegKey HKCU "${UNINSTALL_KEY}"
!endif
  Delete "$INSTDIR\${APP_FILE}"
  Delete "$INSTDIR\Microsoft.Web.WebView2.Core.dll"
  Delete "$INSTDIR\Microsoft.Web.WebView2.Wpf.dll"
  Delete "$INSTDIR\WebView2Loader.dll"
  Delete "$INSTDIR\WebView2-LICENSE.txt"
  Delete "$INSTDIR\WebView2-NOTICE.txt"
  Delete "$INSTDIR\ProgressDesk.installed"
  Delete "$INSTDIR\ProgressDesk.updated"
  Delete "${DESKTOP_LINK}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
