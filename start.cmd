@echo off
setlocal
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Install Node.js 22.12+ or 24 LTS, then run this file again.
  pause
  exit /b 1
)
if not exist "node_modules\.bin\vite.cmd" (
  call npm ci
  if errorlevel 1 (
    pause
    exit /b 1
  )
)

if /i "%~1"=="--frontend-only" (
  set "THUNDERCAT_BACKEND_PORT="
  call npm run dev -- --open
  if errorlevel 1 pause
  exit /b
)
where python >nul 2>nul
if errorlevel 1 (
  echo Python 3.11 or newer is required. Use start.cmd --frontend-only for offline mode.
  pause
  exit /b 1
)
python -m backend.launch
if errorlevel 1 pause
