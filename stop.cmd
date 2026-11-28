@echo off
rem Stops the assistants and closes the Consult Room. See open.ps1.
powershell -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0open.ps1" -Stop
