@echo off
rem Starts the simulator and opens it in the browser. Close this window to stop it.
cd /d "%~dp0"
set PY=python
where python >nul 2>nul || set PY=py
where %PY% >nul 2>nul || (
  echo Python 3 is needed to run this project. Get it from https://www.python.org/downloads/
  pause
  exit /b 1
)
%PY% serve.py
if errorlevel 1 pause
