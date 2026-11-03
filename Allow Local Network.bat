@echo off
setlocal
set "JNC_NETWORK_SETUP=%~dp0scripts\allow-local-network.ps1"
powershell.exe -NoProfile -ExecutionPolicy Bypass -Command "$script=$env:JNC_NETWORK_SETUP; $args='-NoProfile -NoExit -ExecutionPolicy Bypass -File '+[char]34+$script+[char]34; Start-Process powershell.exe -Verb RunAs -ArgumentList $args -Wait"
if errorlevel 1 pause
