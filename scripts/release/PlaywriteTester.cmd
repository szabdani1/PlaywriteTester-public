@echo off
rem Double-click to start PlaywriteTester. It opens in its own app window when ready;
rem closing that window quits it, with everything it started. This console only
rem shows while it starts (minimized). Its log: %LOCALAPPDATA%\PlaywriteTester\data\logs\app.log.
if not "%~1"=="min" (
  start "PlaywriteTester" /min cmd /c ""%~f0" min"
  exit /b
)
title PlaywriteTester
cd /d "%~dp0"
"%~dp0node\node.exe" "%~dp0app\start.mjs"
rem On failure keep this window (with the logs) open.
if errorlevel 1 pause
