@echo off
setlocal
set "JNC_PRINTER_SETUP=%~dp0app\scripts\enable-print-monitoring.ps1"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$script=$env:JNC_PRINTER_SETUP; $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value; $args='-NoProfile -NoExit -ExecutionPolicy Bypass -File '+[char]34+$script+[char]34+' -DashboardAccountSid '+$sid; Start-Process powershell.exe -Verb RunAs -ArgumentList $args -Wait"
if errorlevel 1 pause
