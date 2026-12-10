@echo off
title G-Code Visualizer (Vite Dev Server)
cd /d "%~dp0"

netstat -ano | findstr ":5173 " | findstr "LISTENING" >nul 2>&1
if %errorlevel%==0 (
    echo Dev server already running on http://localhost:5173/
    start "" "http://localhost:5173/"
    exit /b 0
)

echo Starting G-Code Visualizer on http://localhost:5173/ ...
echo Close this window to stop the server.
npm run dev
if %errorlevel% neq 0 (
    echo.
    echo Failed to start dev server. Make sure Node.js is installed and run "npm install".
    pause
)
