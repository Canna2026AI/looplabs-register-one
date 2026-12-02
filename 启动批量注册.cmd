@echo off
cd /d "%~dp0"
if exist "D:\node.exe" (
  "D:\node.exe" "%~dp0batch-register.cjs"
) else (
  node "%~dp0batch-register.cjs"
)
pause
