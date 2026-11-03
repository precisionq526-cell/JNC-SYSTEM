@echo off
setlocal
if exist "%~dp0runtime\node.exe" if exist "%~dp0app\server.js" (
  "%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\run-portable-dashboard.ps1" %*
  if errorlevel 1 pause
  exit /b
)
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\run-dashboard.ps1" %*
set "dashboardExitCode=%errorlevel%"
if not "%dashboardExitCode%"=="0" pause
exit /b %dashboardExitCode%
