; TRAY Control Deck — Windows installer (NSIS 3, Unicode). Spec §21.1.
; Build (Linux or Windows):  makensis -DAPPDIR=<publish dir> -DOUTFILE=<exe> installer/setup.nsi
Unicode true
ManifestDPIAware true
SetCompressor /SOLID lzma
SetCompressorDictSize 64
RequestExecutionLevel admin          ; needed for Program Files + firewall rule. The Engine itself always runs non-elevated.

!ifndef APPDIR
  !define APPDIR "..\windows\out\app"
!endif
!ifndef OUTFILE
  !define OUTFILE "..\dist\TRAY_Control_Deck_Setup.exe"
!endif
!define PRODUCT "TRAY Control Deck"
!define VERSION "1.2.0"
!define PUBLISHER "TRAY"
!define UNINSTKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\TRAYControlDeck"
!define RUNKEY "Software\Microsoft\Windows\CurrentVersion\Run"
!define PORT "43728"

Name "${PRODUCT}"
OutFile "${OUTFILE}"
InstallDir "$PROGRAMFILES64\TRAY Control Deck"
InstallDirRegKey HKLM "${UNINSTKEY}" "InstallLocation"
BrandingText "TRAY Control Deck ${VERSION}"
VIProductVersion "1.2.0.0"
VIAddVersionKey "ProductName" "${PRODUCT}"
VIAddVersionKey "FileDescription" "TRAY Control Deck Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "CompanyName" "${PUBLISHER}"
VIAddVersionKey "LegalCopyright" "TRAY"

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"
!include "FileFunc.nsh"

!define MUI_ICON "..\assets\icons\traydeck.ico"
!define MUI_UNICON "..\assets\icons\traydeck.ico"
!define MUI_WELCOMEFINISHPAGE_BITMAP "..\assets\icons\installer-side.bmp"
!define MUI_HEADERIMAGE
!define MUI_HEADERIMAGE_BITMAP "..\assets\icons\installer-header.bmp"
!define MUI_HEADERIMAGE_RIGHT
!define MUI_ABORTWARNING
; dark welcome/finish pages that match the side artwork and the HTML Studio
!define MUI_BGCOLOR "0B0F1A"
!define MUI_TEXTCOLOR "EEF2FB"
!define MUI_INSTFILESPAGE_COLORS "C9D3EA 0B0F1A"
!define MUI_INSTFILESPAGE_PROGRESSBAR "smooth"
!define MUI_COMPONENTSPAGE_SMALLDESC
!define MUI_WELCOMEPAGE_TITLE "TRAY Control Deck ${VERSION} 설치"
!define MUI_WELCOMEPAGE_TEXT "Windows PC를 Android 태블릿 스트림덱·실시간 모니터로 조작하는 TRAY Control Deck을 설치합니다.$\r$\n$\r$\n• Control Deck Engine (트레이 상주, 일반 사용자 권한)$\r$\n• Control Deck Studio (새 HTML 디자인 · 애니메이션 조작대 편집기)$\r$\n$\r$\n외부 서버·회원가입 없이 같은 Wi-Fi/LAN에서 직접 연결합니다.$\r$\n$\r$\n이 설치 파일은 코드 서명되지 않은 개인용 빌드일 수 있으며, Windows SmartScreen 경고가 표시될 수 있습니다. 배포처의 SHA256SUMS.txt로 파일을 확인해 주세요."
!define MUI_FINISHPAGE_TITLE "설치가 완료되었습니다"
!define MUI_FINISHPAGE_TEXT "태블릿에 TRAY Control Deck 앱(APK)을 설치한 뒤, Studio의 '연결 · 기기'에서 QR 코드로 한 번만 연결하면 다음부터 자동으로 이어집니다.$\r$\n$\r$\nStudio 화면은 Windows에 기본 포함된 WebView2로 표시됩니다. WebView2가 없는 PC에서는 기존(클래식) 화면으로 자동 실행됩니다."
!define MUI_FINISHPAGE_RUN
!define MUI_FINISHPAGE_RUN_TEXT "TRAY Control Deck Studio 실행"
!define MUI_FINISHPAGE_RUN_FUNCTION LaunchStudio
!define MUI_FINISHPAGE_SHOWREADME "$INSTDIR\README_KO.md"
!define MUI_FINISHPAGE_SHOWREADME_TEXT "사용 설명서 열기"
!define MUI_FINISHPAGE_SHOWREADME_NOTCHECKED

!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_LICENSE "..\LICENSES\THIRD_PARTY_NOTICES.md"
!insertmacro MUI_PAGE_COMPONENTS
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_COMPONENTS
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Korean"

; ───────────────────────── helpers ─────────────────────────
!macro StopEngine
  DetailPrint "실행 중인 엔진/Studio를 정상 종료하는 중…"
  nsExec::Exec 'taskkill /IM TrayControlDeck.Studio.exe'
  nsExec::Exec 'taskkill /IM TrayControlDeck.Engine.exe'
  Sleep 2500
  nsExec::Exec 'taskkill /F /IM TrayControlDeck.Studio.exe'
  nsExec::Exec 'taskkill /F /IM TrayControlDeck.Engine.exe'
  nsExec::Exec 'taskkill /F /IM TrayControlDeck.SensorHelper.exe'
  nsExec::Exec 'taskkill /F /IM PresentMon.exe'
!macroend

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "TRAY Control Deck은 64비트(x64) Windows 10/11 전용입니다."
    Abort
  ${EndIf}
  SetRegView 64
FunctionEnd

Function LaunchStudio
  ; launch through Explorer so Studio/Engine start with the user's normal (non-elevated) token
  Exec '"$WINDIR\explorer.exe" "$INSTDIR\TrayControlDeck.Studio.exe"'
FunctionEnd

; ───────────────────────── sections ─────────────────────────
Section "!TRAY Control Deck (Engine + Studio)" SecCore
  SectionIn RO
  SetShellVarContext current
  !insertmacro StopEngine
  ; update: back up the user's database before replacing binaries (data itself is never touched)
  ${If} ${FileExists} "$LOCALAPPDATA\TRAY\ControlDeck\db\deck.db"
    CreateDirectory "$LOCALAPPDATA\TRAY\ControlDeck\backups"
    ${GetTime} "" "L" $0 $1 $2 $3 $4 $5 $6
    CopyFiles /SILENT "$LOCALAPPDATA\TRAY\ControlDeck\db\deck.db" "$LOCALAPPDATA\TRAY\ControlDeck\backups\pre-update-$2$1$0-$4$5$6.db"
    DetailPrint "기존 데이터베이스를 백업했습니다 (pre-update)."
  ${EndIf}
  SetOutPath "$INSTDIR"
  SetOverwrite on
  ClearErrors
  File /r /x "PresentMon.exe" /x "TrayControlDeck.SensorHelper.*" "${APPDIR}\*.*"
  File "..\docs\README_KO.md"
  File "..\docs\KNOWN_LIMITATIONS.md"
  File "..\LICENSES\THIRD_PARTY_NOTICES.md"
  ${If} ${Errors}
    MessageBox MB_ICONSTOP "파일을 복사하지 못했습니다 (디스크 공간/권한 확인). 설치를 중단합니다."
    Abort
  ${EndIf}
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  SetShellVarContext all
  CreateDirectory "$SMPROGRAMS\TRAY Control Deck"
  CreateShortCut "$SMPROGRAMS\TRAY Control Deck\TRAY Control Deck Studio.lnk" "$INSTDIR\TrayControlDeck.Studio.exe" "" "$INSTDIR\TrayControlDeck.Studio.exe" 0
  CreateShortCut "$SMPROGRAMS\TRAY Control Deck\TRAY Control Deck 엔진 시작.lnk" "$INSTDIR\TrayControlDeck.Engine.exe" "--background" "$INSTDIR\TrayControlDeck.Engine.exe" 0
  CreateShortCut "$SMPROGRAMS\TRAY Control Deck\제거.lnk" "$INSTDIR\Uninstall.exe"
  ; uninstall registration with the real installed size
  WriteRegStr HKLM "${UNINSTKEY}" "DisplayName" "${PRODUCT}"
  WriteRegStr HKLM "${UNINSTKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${UNINSTKEY}" "Publisher" "${PUBLISHER}"
  WriteRegStr HKLM "${UNINSTKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${UNINSTKEY}" "DisplayIcon" "$INSTDIR\TrayControlDeck.Studio.exe"
  WriteRegStr HKLM "${UNINSTKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegDWORD HKLM "${UNINSTKEY}" "NoModify" 1
  WriteRegDWORD HKLM "${UNINSTKEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  WriteRegDWORD HKLM "${UNINSTKEY}" "EstimatedSize" $0
SectionEnd

Section "개인 네트워크 방화벽 허용 (TCP ${PORT}, 로컬 서브넷만)" SecFirewall
  DetailPrint "Windows 방화벽 규칙 등록 (개인 프로필 · 로컬 서브넷 한정)…"
  nsExec::Exec 'netsh advfirewall firewall delete rule name="TRAY Control Deck"'
  nsExec::Exec 'netsh advfirewall firewall delete rule name="TRAY Control Deck (mDNS)"'
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="TRAY Control Deck" dir=in action=allow program="$INSTDIR\TrayControlDeck.Engine.exe" enable=yes profile=private protocol=TCP localport=${PORT} remoteip=localsubnet'
  Pop $0
  ${If} $0 != 0
    MessageBox MB_ICONEXCLAMATION "방화벽 규칙을 등록하지 못했습니다 (코드 $0). Studio > 연결 > 네트워크 진단에서 확인해 주세요."
  ${EndIf}
  nsExec::ExecToLog 'netsh advfirewall firewall add rule name="TRAY Control Deck (mDNS)" dir=in action=allow program="$INSTDIR\TrayControlDeck.Engine.exe" enable=yes profile=private protocol=UDP localport=5353 remoteip=localsubnet'
SectionEnd

Section "Windows 로그인 시 엔진 자동 시작" SecAutostart
  SetShellVarContext current
  WriteRegStr HKCU "${RUNKEY}" "TRAY Control Deck" '"$INSTDIR\TrayControlDeck.Engine.exe" --background'
SectionEnd

Section "게임 FPS 측정 도구 (Intel PresentMon, MIT)" SecPresentMon
  SetOutPath "$INSTDIR\tools"
  File "${APPDIR}\tools\PresentMon.exe"
SectionEnd

Section /o "관리자 권한 센서 도우미 (CPU 온도·전력·팬)" SecHelper
  SetOutPath "$INSTDIR"
  File "${APPDIR}\TrayControlDeck.SensorHelper.*"
  DetailPrint "센서 도우미는 Studio > 센서 화면에서 '도우미 설치/시작'으로 활성화합니다 (로그인 작업 등록)."
SectionEnd

Section /o "바탕 화면 바로 가기" SecDesktop
  SetShellVarContext current
  CreateShortCut "$DESKTOP\TRAY Control Deck Studio.lnk" "$INSTDIR\TrayControlDeck.Studio.exe"
SectionEnd

!insertmacro MUI_FUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${SecCore} "백그라운드 엔진(트레이)과 Studio 편집기. .NET 런타임 포함(별도 설치 불필요)."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecFirewall} "태블릿이 이 PC에 연결할 수 있도록 '개인' 네트워크의 같은 서브넷에서만 TCP ${PORT}를 허용합니다. 공용 네트워크는 열지 않습니다."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecAutostart} "Windows에 로그인하면 엔진을 트레이에서 자동 실행합니다 (Studio 설정에서 언제든 끌 수 있음)."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecPresentMon} "FPS·프레임타임·1% LOW 측정용 Intel PresentMon 2.4.1. 측정 시 관리자 권한 또는 'Performance Log Users' 그룹이 필요할 수 있습니다."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecHelper} "LibreHardwareMonitor 기반 읽기 전용 센서 도우미 파일을 설치합니다. 실제 실행 등록은 Studio에서 UAC 승인 후 진행합니다."
  !insertmacro MUI_DESCRIPTION_TEXT ${SecDesktop} "바탕 화면에 Studio 바로 가기를 만듭니다."
!insertmacro MUI_FUNCTION_DESCRIPTION_END

; ───────────────────────── uninstall ─────────────────────────
Section "un.프로그램 제거" UnSecCore
  SectionIn RO
  SetRegView 64
  !insertmacro StopEngine
  nsExec::Exec 'schtasks /Delete /TN "TRAY Control Deck Sensor Helper" /F'
  nsExec::Exec 'netsh advfirewall firewall delete rule name="TRAY Control Deck"'
  nsExec::Exec 'netsh advfirewall firewall delete rule name="TRAY Control Deck (mDNS)"'
  SetShellVarContext current
  DeleteRegValue HKCU "${RUNKEY}" "TRAY Control Deck"
  Delete "$DESKTOP\TRAY Control Deck Studio.lnk"
  SetShellVarContext all
  RMDir /r "$SMPROGRAMS\TRAY Control Deck"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKLM "${UNINSTKEY}"
SectionEnd

Section /o "un.사용자 데이터 삭제 (프로필·백업·기기 인증·센서 기록)" UnSecData
  SetShellVarContext current
  MessageBox MB_YESNO|MB_ICONEXCLAMATION "조작대 프로필, 백업, 페어링 정보, 센서 기록을 모두 삭제합니다. 되돌릴 수 없습니다. 계속할까요?" IDNO +2
  RMDir /r "$LOCALAPPDATA\TRAY\ControlDeck"
SectionEnd

Section "-un.Studio 화면 캐시" UnSecCache
  ; WebView2 browser cache of the HTML Studio (no user data; recreated on next start)
  SetShellVarContext current
  RMDir /r "$LOCALAPPDATA\TRAY Control Deck\Studio"
  RMDir "$LOCALAPPDATA\TRAY Control Deck"
SectionEnd

!insertmacro MUI_UNFUNCTION_DESCRIPTION_BEGIN
  !insertmacro MUI_DESCRIPTION_TEXT ${UnSecCore} "프로그램 파일, 자동 시작, 방화벽 규칙, 센서 도우미 작업을 제거합니다."
  !insertmacro MUI_DESCRIPTION_TEXT ${UnSecData} "기본적으로 사용자 데이터는 보존됩니다. 선택하면 모든 데이터를 삭제합니다."
!insertmacro MUI_UNFUNCTION_DESCRIPTION_END
