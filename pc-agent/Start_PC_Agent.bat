@echo off
setlocal
chcp 65001 >nul
title Home PC Control Agent (ZeroTier + Sunshine)
cd /d "%~dp0"
if "%PC_CONTROL_PASSWORD%"=="" (
    set /p PC_CONTROL_PASSWORD=PC Kontrol Sifresi (min 6 karakter): 
)
node agent.mjs
pause
