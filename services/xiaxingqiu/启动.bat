@echo off
chcp 65001 >nul
REM 双击此文件即可一键启动前端 (51888) + 后端 (3000)；可带参数如 --no-open
cd /d "%~dp0"
where node >nul 2>nul || (echo [错误] 未检测到 Node.js，请先安装：https://nodejs.org & pause & exit /b 1)
node start.js %*
echo.
echo 服务已停止，按任意键关闭窗口…
pause >nul
