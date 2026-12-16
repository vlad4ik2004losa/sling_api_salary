@echo off
cd /d "%~dp0"
echo ============================================================
echo   HTTPS ТУНЕЛЬ ДЛЯ TELEGRAM MINI APP
echo ============================================================
echo.
echo [1/2] НЕ ЗАКРИВАЙ ЦЕ ВIКНО! Якщо закрити - буде помилка 503.
echo [2/2] Пiдключаю HTTPS тунель до порту 8765...
echo.

ssh -o StrictHostKeyChecking=no -o ServerAliveInterval=30 -R 80:127.0.0.1:8765 nokey@localhost.run
pause
