@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo 正在启动轻影解析服务 (http://127.0.0.1:3456)...
start "" http://127.0.0.1:3456
node server.js
pause
