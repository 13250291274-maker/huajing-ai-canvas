@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0" || exit /b 1
if not exist "package.json" goto :fail
if exist "node_modules\electron\dist\electron.exe" goto :start
where npm.cmd >nul 2>&1
if errorlevel 1 (
  echo 请先安装 Node.js 24 Windows x64 版本，再重新打开此文件。
  goto :fail
)
if exist "node_modules" (
  echo 当前依赖不完整。请在全新目录解压，或查阅 Huajing-All-Platforms-Guide.md。
  goto :fail
)
echo 首次运行需要联网下载项目依赖和 Electron。不会推送或发布项目。
call npm.cmd ci
if errorlevel 1 goto :fail
:start
call ".\node_modules\.bin\electron.cmd" .
if errorlevel 1 goto :fail
popd
exit /b 0
:fail
echo 启动未完成。请保留上方错误提示。
pause
popd
exit /b 1
