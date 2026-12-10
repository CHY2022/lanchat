@echo off
chcp 936 >nul
title 局域网聊天室 - 服务器
cd /d "%~dp0"
setlocal enabledelayedexpansion

REM ===== 查找 Node.js =====
set "NODE_EXE="
where node >nul 2>nul
if not errorlevel 1 set "NODE_EXE=node"
if not defined NODE_EXE if exist "%ProgramFiles%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles%\nodejs\node.exe"
if not defined NODE_EXE if exist "%ProgramFiles(x86)%\nodejs\node.exe" set "NODE_EXE=%ProgramFiles(x86)%\nodejs\node.exe"
if not defined NODE_EXE if exist "%LOCALAPPDATA%\Programs\nodejs\node.exe" set "NODE_EXE=%LOCALAPPDATA%\Programs\nodejs\node.exe"

if not defined NODE_EXE goto :none

REM ===== 版本检查（需 18 及以上）=====
set "NODEVER="
for /f "delims=" %%v in ('"%NODE_EXE%" -v 2^>nul') do set "NODEVER=%%v"
if not defined NODEVER goto :none
set "NV=!NODEVER:v=!"
set "NODEMAJOR="
for /f "tokens=1 delims=." %%a in ("!NV!") do set "NODEMAJOR=%%a"
if !NODEMAJOR! LSS 18 goto :old

REM ===== 依赖检查 =====
if not exist "node_modules" (
  echo.
  echo [提示] 未找到依赖文件夹 node_modules，正在尝试自动安装，需要联网，请稍候 ...
  call npm install --no-audit --no-fund
  if errorlevel 1 (
    echo.
    echo [错误] 依赖安装失败。请确认已联网，或在命令行进入本目录执行：  npm install
    echo        若提示找不到 npm，说明 Node.js 未正确安装，请重新安装并勾选 Add to PATH。
    echo.
    pause
    exit /b 1
  )
)

echo.
echo ======================================================
echo   局域网聊天室 正在启动，请稍候 ...
echo   启动后会显示本机地址与局域网地址，并自动打开本机网页；
echo   手机 / 其他电脑请用窗口显示的“局域网访问”地址打开。
echo   关闭本窗口即停止服务器。
echo ======================================================
echo.

start "" cmd /c "timeout /t 3 /nobreak >nul & start http://localhost:8080"
"%NODE_EXE%" server.js

echo.
echo 服务器已停止。若上方提示端口被占用，请关闭占用 8080 端口的程序后重试。
pause
exit /b 0

:old
echo.
echo [错误] 检测到 Node.js 版本为 !NODEVER!，版本过低。
echo        本程序需要 Node.js 18 或更高版本，请下载安装新版后再运行。
echo.
goto :askdl

:none
echo.
echo [错误] 未检测到 Node.js，本程序需要先安装 Node.js（免费，只需安装一次）。
echo.
echo   官方下载地址：  https://nodejs.org/zh-cn/download
echo   国内镜像下载：  https://npmmirror.com/mirrors/node/
echo.
echo   安装要点：一路点击“下一步”即可，请保持勾选 “Add to PATH”；
echo   安装完成后，关闭本窗口，重新双击本文件即可运行。
echo.

:askdl
set "OPEN="
set /p OPEN="是否现在打开下载页面？(Y/N) "
if /i "%OPEN%"=="Y" (
  start "" "https://nodejs.org/zh-cn/download"
  echo.
  echo   已在浏览器打开下载页面，安装完成后请重新双击本文件。
)
echo.
pause
exit /b 1
