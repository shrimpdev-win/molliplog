<p align="center"><img src="app-icon.svg" width="88" alt="몰입로그 (Molliplog)"></p>
<h1 align="center">몰입로그 (Molliplog)</h1>
<p align="center">프로젝트별 독립 타이머, Windows 프로그램 자동 감지, 비례 크기 미니 모드, 나만의 캐릭터와 함께 작업 기록을 내 PC에 쌓는 로컬 우선 집중 타이머입니다.</p>

<p align="center">
  <a href="https://shrimpdev.win/ko/programs/molliplog/"><img alt="shrimpdev.win 다운로드" src="https://img.shields.io/badge/Download-shrimpdev.win-0f6cbd"></a>
  <a href="https://github.com/shrimpdev-win/molliplog/actions/workflows/check.yml"><img alt="Checks" src="https://github.com/shrimpdev-win/molliplog/actions/workflows/check.yml/badge.svg"></a>
  <a href="LICENSE"><img alt="GPL-3.0-only" src="https://img.shields.io/badge/License-GPL--3.0-blue"></a>
  <a href="https://shrimpdev.win/ko/programs/molliplog/"><img alt="Version v0.2.50" src="https://img.shields.io/badge/Version-v0.2.50-326d54"></a>
  <img alt="Tauri 2 · Rust · React 19" src="https://img.shields.io/badge/Stack-Tauri%202%20%C2%B7%20Rust%20%C2%B7%20React%2019-43556c">
  <img alt="Windows x64" src="https://img.shields.io/badge/Platform-Windows%20x64-0078d4">
  <img alt="EN · KO · JA · ZH" src="https://img.shields.io/badge/Languages-EN%20%C2%B7%20KO%20%C2%B7%20JA%20%C2%B7%20ZH-654e88">
</p>

<p align="center">
  <strong><a href="https://shrimpdev.win/ko/programs/molliplog/">공식 사이트 및 Windows 다운로드 (shrimpdev.win)</a></strong> · <a href="https://shrimpdev.win/en/programs/molliplog/">English Download Page</a>
</p>

[English](README.md) | **한국어**

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshots/hero-dark.png">
  <source media="(prefers-color-scheme: light)" srcset="docs/screenshots/hero-light.png">
  <img src="docs/screenshots/hero-light.png" alt="프로젝트 타이머와 몰리 캐릭터, 집중 제어 버튼이 표시된 몰입로그 메인 화면" width="100%">
</picture>

## 왜 몰입로그인가요?

공부·그림·글쓰기·개발처럼 성격이 다른 일마다 알맞은 타이머를 따로 두고, 실제 집중한 구간만 내 Windows PC에 차곡차곡 기록합니다. 회원가입이나 클라우드 없이 오프라인으로 바로 시작할 수 있으며, 작업 중인 프로그램을 자동 감지하거나 작은 미니 창으로 띄워 두고 나만의 캐릭터·배경·사운드팩으로 매일 켜고 싶은 집중 공간을 만들 수 있습니다.

| 미니 모드 (캐릭터 카드) | 작업 기록 및 분석 |
| :--- | :--- |
| <img src="docs/screenshots/mini-companion.png" width="320" alt="작업 화면 위에 띄워 둔 몰입로그 캐릭터 카드 미니 모드"> | <img src="docs/screenshots/records-light.png" width="360" alt="기간별 작업 합계와 프로젝트별 기록 목록을 보여 주는 기록 화면"> |

## 주요 기능

| 영역 | 동작 방식 |
| --- | --- |
| 프로젝트별 독립 타이머 | 프로젝트마다 **뽀모도로**(목표 이후 이어서 재는 **초과 집중 Flow** 지원), **스톱워치**(랩 기록), **카운트다운**(`1~1440`분)을 선택하고 여러 타이머를 독립적으로 실행합니다. |
| Windows 프로그램 감지 및 자리 비움 멈춤 | 프로젝트에 여러 데스크톱 실행 파일이나 UWP 앱을 등록해 해당 창이 맨 앞에 있을 때만 측정하고, 프로그램 실행 시 자동 시작과 `1~7200`초 무입력 자동 일시정지를 설정할 수 있습니다. |
| 비례 조절 미니 모드 3종 | **캐릭터 카드 · 가로 카드 · 슬림 바** 중 원하는 디자인을 고르고 `50%~200%` 비율(현재 화면 크기에 맞춰 자동 제한)로 크기를 조절합니다. 항상 위에 고정할 수 있으며 빈 영역을 더블클릭하면 큰 창으로 바로 돌아옵니다. |
| 기본 3종·커스텀 캐릭터 · 배경 · 사운드 · 타임 인증 | 설정에서 **기본 몰리 · 선화 몰리 · 도트 몰리** 3종 기본 캐릭터를 바로 고르거나, 정지 이미지·스프라이트 시트·GIF·APNG·움직이는 WebP·Aseprite/TexturePacker 아틀라스를 6가지 상태에 연결할 수 있습니다. 내 배경 갤러리(최대 `12`장 · 총 `40MB` + 기본 배경), 나만의 사운드팩(`20`팩 · `60MB`), 랩 시간을 포함할 수 있는 `1080×1080` **타임 인증 PNG** 저장을 지원합니다. |
| 로컬 우선 저장 및 선택적 Google Drive 동기화 | 원자적 로컬 파일 저장, 수동 JSON 백업·복원, 정밀 CSV 3종 내보내기를 제공합니다. 원할 때만 **Google Drive** 전용 `appDataFolder`로 동기화하며, 로그인 토큰은 Windows **DPAPI**로 암호화해 보관하고 오래된 원격 백업도 직접 정리할 수 있습니다. |
| 4개 언어 오프라인 지원 | **한국어 · English · 日本語 · 简体中文** 인터페이스를 앱에 내장해 오프라인에서도 전환할 수 있습니다. 사용자가 입력한 프로젝트 이름과 기록은 번역하지 않고 원문 그대로 유지합니다. |

### 단축키

| 단축키 | 적용 범위 | 동작 |
| --- | --- | --- |
| `Space` | 앱 내부 | 현재 타이머 시작 · 일시정지 |
| `L` | 앱 내부 | 스톱워치 랩 기록 |
| `M` | 앱 내부 | 미니 모드 전환 |
| `Ctrl+Alt+Space` *(변경 가능)* | 전역 (선택, Windows) | 다른 앱 사용 중 타이머 시작 · 일시정지 |
| `Ctrl+Alt+M` *(변경 가능)* | 전역 (선택, Windows) | 다른 앱 사용 중 미니 모드 전환 |

## 다운로드 및 설치

공식 Windows x64 설치 파일은 개발새우 공식 웹사이트에서 내려받을 수 있습니다.

- **한국어**: [**개발새우(shrimpdev.win)에서 몰입로그 내려받기**](https://shrimpdev.win/ko/programs/molliplog/)
- **English**: [**Download on shrimpdev.win**](https://shrimpdev.win/en/programs/molliplog/)
- **日本語**: [shrimpdev.win でダウンロード](https://shrimpdev.win/ja/programs/molliplog/) · **简体中文**: [在 shrimpdev.win 下载](https://shrimpdev.win/zh/programs/molliplog/)

`Molliplog_0.2.50_x64-setup.exe`를 실행하면 4개 언어 지원 **몰리 포켓 카드** 설치 마법사로 기존 기록·설정·캐릭터를 유지한 채 간편하게 설치하거나 업데이트할 수 있습니다.

## 소스 빌드 및 검증

Windows 환경에 **Node.js 24 LTS**, **Rust stable** MSVC 도구 체인, **Visual Studio Build Tools**(C++를 사용한 데스크톱 개발), **Microsoft Edge WebView2 런타임**을 설치합니다.

몰입로그는 `.env.local` 파일 없이도 모든 로컬 기능이 동작합니다. 본인 소유의 OAuth 클라이언트로 Google Drive 동기화를 테스트할 때만 [`env.example`](env.example)을 `.env.local`로 복사해 값을 채워 주세요.

```powershell
npm ci
npm run tauri dev  # 데스크톱 앱 실행 (Vite 개발 서버를 자동으로 함께 기동)
# npm run dev      # 선택: 웹 화면만 http://localhost:1420 에서 실행
```

저장소 루트에서 타입 검사, 단위 테스트, Rust 테스트를 실행할 수 있습니다.

```powershell
npm run check
npm test
cargo test --locked --manifest-path src-tauri/Cargo.toml
cargo test --locked --manifest-path installer/Cargo.toml
```

## 문서

| 내용 | 문서 |
| --- | --- |
| 버전별 변경 기록 | [변경 기록 (CHANGELOG.md)](CHANGELOG.md) |
| 개발 및 기여 안내 | [기여 안내 (CONTRIBUTING.md)](CONTRIBUTING.md) |
| 보안 모델 및 취약점 제보 | [보안 정책 (SECURITY.md)](SECURITY.md) |
| Windows 코드 서명 및 개인정보 정책 | [코드 서명 정책 (CODE_SIGNING.md)](CODE_SIGNING.md) |

## 코드 서명 정책 (Code signing policy)

Free code signing provided by [SignPath.io](https://signpath.io/), certificate by [SignPath Foundation](https://signpath.org/).

- **커미터 · 리뷰어 · 승인자**: [`@shrimpdev-win`](https://github.com/shrimpdev-win) (GitHub 및 SignPath 접근 전원 다단계 인증(MFA) 적용)
- **빌드 출처 및 개인정보 보호**: 이 공개 저장소의 GitHub-hosted 러너에서 빌드된 공식 Windows 릴리스 바이너리만 서명 요청 대상입니다. 몰입로그는 텔레메트리나 사용 통계를 수집하지 않으며, 서명 범위·업데이트 확인·선택적 Google Drive 동기화 개인정보 정책은 [CODE_SIGNING.md](CODE_SIGNING.md)에서 확인할 수 있습니다.

## 라이선스

Copyright © 2026 shrimpdev. 몰입로그(Molliplog)는 GNU General Public License v3.0(`GPL-3.0-only`)으로 배포합니다. 자세한 내용은 [LICENSE](LICENSE)를 참고하세요.

- 내장 UI 글꼴(**주아**, **고운돋움**)은 SIL Open Font License 1.1(`OFL-1.1`)을 따릅니다.
- `src-tauri/installer/`의 Windows NSIS 설치 템플릿은 Tauri CLI의 MIT 라이선스 템플릿을 기반으로 합니다([`src-tauri/installer/TAURI-LICENSE-MIT`](src-tauri/installer/TAURI-LICENSE-MIT)).
