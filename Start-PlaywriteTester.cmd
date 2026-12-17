@echo off
rem Double-click to start PlaywriteTester. It opens in its own app window when ready;
rem closing that window quits it, with everything it started. This console only
rem shows while it starts (minimized); the app runs in the background, its log in
rem .pwt\logs\app.log.
if not "%~1"=="min" (
  start "PlaywriteTester" /min cmd /c ""%~f0" min"
  exit /b
)
title PlaywriteTester
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  powershell -NoProfile -Command "Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show('Node.js is not installed. Install Node.js 24 LTS from https://nodejs.org and try again.', 'PlaywriteTester', 'OK', 'Error') | Out-Null"
  exit /b 1
)

node scripts\start.mjs
rem On failure keep this window (with the logs) open.
if errorlevel 1 pause
