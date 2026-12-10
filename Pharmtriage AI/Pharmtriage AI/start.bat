@echo off
chcp 65001 >nul
echo Starting PharmTriage AI Local Server...
start "" http://localhost:8080/
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server.ps1" -Port 8080
pause
