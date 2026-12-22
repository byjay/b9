@echo off
chcp 65001 >nul
setlocal EnableExtensions
title MultiWeb Grid 9 - Windows .exe 설치 파일 빌드
echo ============================================================
echo   MultiWeb Grid 9 - Windows NSIS .exe 설치 파일 원클릭 빌더
echo ============================================================
echo.

where node >nul 2>&1
if errorlevel 1 (
  echo [오류] Node.js 20 이상이 설치되어 있어야 합니다: https://nodejs.org
  pause
  exit /b 1
)

cd /d "%~dp0.."

echo [1/4] 기본 의존성 설치 중 (npm install)...
call npm install
if errorlevel 1 goto :fail

echo [2/4] 프론트엔드 및 내장 제어 서버 빌드 중...
call npm run build
if errorlevel 1 goto :fail
call npm run build:server
if errorlevel 1 goto :fail

echo [3/4] Electron 및 electron-builder 패키징 도구 확인 중...
call npx --yes electron-builder --version >nul 2>&1
if errorlevel 1 (
  echo electron 및 electron-builder를 설치합니다...
  call npm install -D electron electron-builder
  if errorlevel 1 goto :fail
)

echo [4/4] Windows NSIS .exe 설치 파일 및 Portable .exe 생성 중...
call npx --yes electron-builder --win nsis portable --x64 --config electron-builder.json
if errorlevel 1 goto :fail

echo.
echo ============================================================
echo   완료! release\ 폴더에 .exe 설치 파일이 생성되었습니다:
echo     - release\MultiWeb-Grid-9-Setup-1.0.0.exe
echo     - release\MultiWeb-Grid-9-Portable-1.0.0.exe
echo ============================================================
explorer "%cd%\release"
pause
exit /b 0

:fail
echo.
echo [실패] 빌드 도중 오류가 발생했습니다. 위 로그를 확인해 주세요.
pause
exit /b 1
