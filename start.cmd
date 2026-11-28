@echo off
rem Opens the Consult Room in its own window, starting it in the background if it isn't running. See open.ps1.
powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0open.ps1"
