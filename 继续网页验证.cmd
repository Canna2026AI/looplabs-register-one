@echo off
cd /d "%~dp0"
set /p EMAIL=请输入邮箱:
"D:\node.exe" "%~dp0register-one.cjs" --resume --email %EMAIL%
pause
