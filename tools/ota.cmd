@echo off
rem Double-click to upload gateway firmware over WiFi (see ota.ps1)
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0ota.ps1" %*
echo.
pause
