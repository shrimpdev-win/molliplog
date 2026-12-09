; Use Tauri's maintained install/upgrade logic and stable Molliplog registry keys.
; Only the presentation changes. com.molliplog.app remains the data identity.
!define MUI_BGCOLOR "FFF8F3"
!define MUI_TEXTCOLOR "4A3530"
!define MUI_HEADERIMAGE_RIGHT
; Keep image controls inside their allotted area; AspectFitHeight can widen the
; sidebar over the text when Korean font metrics differ from the NSIS defaults.
!define MUI_WELCOMEFINISHPAGE_BITMAP_STRETCH "FitControl"
!define MUI_HEADERIMAGE_BITMAP_STRETCH "FitControl"
; Use the stable English family name and a readable Korean body size.
; Tiny GDI text loses Hangul strokes, especially through scaled/remote displays.
SetFont "Malgun Gothic" 11
LangString MolliplogSetupCaption 1042 "몰입로그 설치"
LangString MolliplogUninstallCaption 1042 "몰입로그 제거"
LangString MolliplogSetupCaption 1033 "Molliplog Setup"
LangString MolliplogUninstallCaption 1033 "Uninstall Molliplog"
Caption "$(MolliplogSetupCaption)"
UninstallCaption "$(MolliplogUninstallCaption)"
!define MUI_WELCOMEPAGE_TITLE "$(MolliplogWelcomeTitle)"
!define MUI_WELCOMEPAGE_TEXT "$(MolliplogWelcomeText)"
!define MUI_FINISHPAGE_TITLE "$(MolliplogFinishTitle)"
!define MUI_FINISHPAGE_TEXT "$(MolliplogFinishText)"
!define MUI_FINISHPAGE_TEXT_LARGE
!define MUI_FINISHPAGE_RUN_TEXT "$(MolliplogRunText)"

LangString MolliplogWelcomeTitle 1042 "작은 집중이 쌓이는 곳,$\r$\n몰입로그"
LangString MolliplogWelcomeText 1042 "오늘의 작업에 집중하고,$\r$\n나만의 작업 리듬을 만들어 보세요.$\r$\n$\r$\n뽀모도로 · 스톱워치 · 타이머$\r$\n프로젝트마다 독립적인 타이머$\r$\n곁에서 함께하는 작은 캐릭터$\r$\n$\r$\n[다음]을 눌러 설치를 시작해 주세요."
LangString MolliplogFinishTitle 1042 "집중할 준비가 되었어요"
LangString MolliplogFinishText 1042 "몰입로그 설치를 마쳤어요.$\r$\n$\r$\n첫 번째 프로젝트를 고르고,$\r$\n가벼운 마음으로 시작해 보세요."
LangString MolliplogRunText 1042 "몰입로그 시작하기"
LangString MolliplogWelcomeTitle 1033 "A little focus, every day.$\r$\nWelcome to Molliplog"
LangString MolliplogWelcomeText 1033 "Make room for focused work and find your own rhythm.$\r$\n$\r$\nPomodoro, stopwatch and timer$\r$\nIndependent timers for each project$\r$\nA small companion by your side$\r$\n$\r$\nChoose Next to begin."
LangString MolliplogFinishTitle 1033 "Ready when you are"
LangString MolliplogFinishText 1033 "Molliplog is ready.$\r$\n$\r$\nPick a project and start small.$\r$\nEvery little moment of focus counts."
LangString MolliplogRunText 1033 "Start Molliplog"

LangString MolliplogUpgradeTitle 1042 "몰입로그 업데이트"
LangString MolliplogUpgradeSubtitle 1042 "익숙한 기록은 그대로, 더 편안한 집중을 위해"
LangString MolliplogUpgradeBody 1042 "새 버전을 설치할 준비가 되었어요.$\r$\n기록, 설정과 캐릭터를 유지하며 업데이트합니다."
LangString MolliplogUpgradeClean 1042 "기존 앱을 정리한 후 설치"
LangString MolliplogUpgradeDirect 1042 "기존 위치에 바로 업데이트"
LangString MolliplogUpgradeHint 1042 "설치가 끝나면 이어서 몰입로그를 사용할 수 있어요."
LangString MolliplogUpgradeTitle 1033 "Update Molliplog"
LangString MolliplogUpgradeSubtitle 1033 "Your familiar workspace, with a little more care"
LangString MolliplogUpgradeBody 1033 "Ready for a fresh start.$\r$\nYour records, settings and characters stay with you."
LangString MolliplogUpgradeClean 1033 "Replace the existing application"
LangString MolliplogUpgradeDirect 1033 "Update in the current location"
LangString MolliplogUpgradeHint 1033 "Once setup finishes, you can pick up where you left off."

; Keep native keyboard navigation and focus indicators while theming all pages.
Function MolliplogPageShow
  Push $0
  Push $1
  Push $2
  GetDlgItem $0 $HWNDPARENT 1046
  Push "$PLUGINSDIR\modern-header.bmp"
  Push $0
  Call MolliplogSmoothBitmap
  Pop $0
  SetCtlColors $HWNDPARENT "4A3530" "FFF8F3"
  FindWindow $0 "#32770" "" $HWNDPARENT
  ${If} $0 != 0
    SetCtlColors $0 "4A3530" "FFF8F3"
    System::Call 'user32::GetWindow(p r0, i 5) p.r1'
    ${DoWhile} $1 != 0
      System::Call 'user32::GetClassNameW(p r1, w .r2, i 256)'
      ${If} $2 == "Static"
      ${OrIf} $2 == "Button"
        SetCtlColors $1 "4A3530" "FFF8F3"
      ${EndIf}
      System::Call 'user32::GetWindow(p r1, i 2) p.r1'
    ${Loop}
  ${EndIf}
  Pop $2
  Pop $1
  Pop $0
FunctionEnd

; Fit the original artwork inside the fixed control with HALFTONE resampling.
; Load the source again because MUI's initial FitControl bitmap is already reduced.
; https://learn.microsoft.com/windows/win32/api/wingdi/nf-wingdi-setstretchbltmode
Function MolliplogSmoothBitmap
  System::Store "S"
  Pop $0
  Pop $R3
  SendMessage $0 ${STM_GETIMAGE} ${IMAGE_BITMAP} 0 $1
  System::Call 'user32::LoadImageW(p 0, w r13, i 0, i 0, i 0, i 0x10) p.r13'
  ${If} $R3 != 0
    System::Alloc 32
    Pop $R2
    System::Call 'gdi32::GetObjectW(p r13, i 24, p $R2)'
    System::Call '*$R2(i, i.r2, i.r3)'
    System::Call 'user32::GetClientRect(p r0, p $R2)'
    System::Call '*$R2(i, i, i.r4, i.r5)'
    System::Free $R2
    ${If} $4 > 0
    ${AndIf} $5 > 0
    ${AndIf} $2 > 0
    ${AndIf} $3 > 0
      ; Preserve aspect ratio, centering any unused space inside the control.
      StrCpy $R4 $4
      IntOp $R5 $4 * $3
      IntOp $R5 $R5 / $2
      ${If} $R5 > $5
        StrCpy $R5 $5
        IntOp $R4 $5 * $2
        IntOp $R4 $R4 / $3
      ${EndIf}
      IntOp $R6 $4 - $R4
      IntOp $R6 $R6 / 2
      IntOp $R7 $5 - $R5
      IntOp $R7 $R7 / 2
      System::Call 'user32::GetDC(p r0) p.r6'
      System::Call 'gdi32::CreateCompatibleDC(p r6) p.r7'
      System::Call 'gdi32::CreateCompatibleDC(p r6) p.r8'
      System::Call 'gdi32::CreateCompatibleBitmap(p r6, i r4, i r5) p.r9'
      ${If} $9 != 0
        System::Call 'gdi32::SelectObject(p r7, p r13) p.r10'
        System::Call 'gdi32::SelectObject(p r8, p r9) p.r11'
        System::Call 'gdi32::CreateSolidBrush(i 0xF3F8FF) p.r18'
        System::Call '*(i 0, i 0, i r4, i r5) p.r19'
        System::Call 'user32::FillRect(p r8, p r19, p r18)'
        System::Free $R9
        System::Call 'gdi32::DeleteObject(p r18)'
        System::Call 'gdi32::SetStretchBltMode(p r8, i 4)'
        System::Call 'gdi32::SetBrushOrgEx(p r8, i 0, i 0, p 0)'
        System::Call 'gdi32::StretchBlt(p r8, i r16, i r17, i r14, i r15, p r7, i 0, i 0, i r2, i r3, i 0x00CC0020) i.r12'
        System::Call 'gdi32::SelectObject(p r7, p $R0)'
        System::Call 'gdi32::SelectObject(p r8, p $R1)'
        ${If} $R2 != 0
          SendMessage $0 ${STM_SETIMAGE} ${IMAGE_BITMAP} $9
          System::Call 'gdi32::DeleteObject(p r1)'
          StrCpy $1 $9
        ${Else}
          System::Call 'gdi32::DeleteObject(p r9)'
        ${EndIf}
      ${EndIf}
      System::Call 'gdi32::DeleteDC(p r7)'
      System::Call 'gdi32::DeleteDC(p r8)'
      System::Call 'user32::ReleaseDC(p r0, p r6)'
    ${EndIf}
    System::Call 'gdi32::DeleteObject(p r13)'
  ${EndIf}
  Push $1
  System::Store "L"
FunctionEnd

!macro NSIS_HOOK_POSTINSTALL
  WriteRegStr SHCTX "${UNINSTKEY}" "DisplayName" "몰입로그 (Molliplog)"
!macroend
