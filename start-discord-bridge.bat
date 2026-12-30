@echo off
rem Greenroom - Discord bridge launcher (visible log window; close it to stop).
rem The bridge can also be started hidden from Streamer.bot via the optional
rem "Discord Bridge Start" action (actions/discord-bridge-start.cs), or with
rem `npm run bridge` from the repo root. Running it twice is harmless - the
rem second launch exits. A newer build with compatible packages may replace
rem the same profile. Set instance, sbWsUrl and guardPort in bridge-profile.json.
rem No %~dp0 (the folder of this file) inside a (...) block anywhere: a ")" in that path would end the block early.
cd /d "%~dp0sidecar"
if errorlevel 1 goto nocd
rem UTF-8 for the console, so the log's dashes and accents are not garbled
chcp 65001 >nul
where node >nul 2>nul
if errorlevel 1 goto nonode
rem Validate the local profile and reserve its guard for the whole install.
node guard-probe.mjs --prepare --profile-dir=. || goto failed
echo Do not click in this window: a click starts a text selection that freezes the console (the title shows Select). Press Esc if it does.
node discord-bridge.mjs --profile-dir=. || goto failed
pause
exit /b 0
:nocd
echo Could not open the sidecar folder next to this file: "%~dp0sidecar"
pause
exit /b 1
:nonode
echo Node.js not found on PATH. Install Node ^>= 22.12 from https://nodejs.org/
pause
exit /b 1
:failed
echo Greenroom could not start. See the message above.
pause
exit /b 1
