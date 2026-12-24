@echo off
setlocal
chcp 65001 >nul
net session >nul 2>&1
if %errorlevel% neq 0 (
    powershell -NoProfile -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
    exit /b
)
title GitHub VPN - Okul + Moonlight Modu (ZeroTier Proxy Uzerinden)
set "APP_DIR=%~dp0GitHub-VPN"
cd /d "%APP_DIR%"
echo ==================================================================
echo  OKUL MODU: ZeroTier kurman gerekmez!
echo  1) VPN baglandiktan sonra Proxy web sayfasina gir.
echo  2) Alt taraftaki "Bilgisayara Baglan" bolumune ozel PC sifreni yaz.
echo  3) Gorunen ZeroTier IP adresini Moonlight uygulamasina ekle.
echo ==================================================================
if exist "%APP_DIR%\runtime\node.exe" (
    "%APP_DIR%\runtime\node.exe" "%APP_DIR%\desktop-vpn\vpn-bridge.mjs" --tun
) else (
    node "%APP_DIR%\desktop-vpn\vpn-bridge.mjs" --tun
)
pause
