@echo off
setlocal
chcp 65001 >nul
title GitHub Proxy - Ev PC (Cloudflare + Tailscale + Moonlight Web)
cd /d "%~dp0"
node --env-file-if-exists=.env scripts/local-host.mjs
pause
