@echo off
cd /d "%~dp0"
title Sling Bot + Mini App Server

echo ============================================================
echo   ЗАПУСК ВСIХ СЛУЖБ: ТУНЕЛЬ + БОТ + ВЕБ-СЕРВЕР
echo ============================================================
echo.
echo 1. Запускаю HTTPS тунель в окремому вiкнi...
start "HTTPS Tunnel (НЕ ЗАКРИВАТИ)" cmd /k "cd /d "%~dp0" && start_tunnel.bat"

echo 2. Запускаю Telegram бота та API сервер...
echo.
.venv\Scripts\python.exe bot.py
pause
