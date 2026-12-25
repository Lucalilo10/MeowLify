@echo off
setlocal
title MeowLify shortcuts
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -Command ^
 "$app = '%~dp0'.TrimEnd('\');" ^
 "$exe = Join-Path $app 'dist\MeowLify-win32-x64\MeowLify.exe';" ^
 "if (-not (Test-Path $exe)) { Write-Host 'MeowLify.exe was not found. Build it first with: npm run build' -ForegroundColor Yellow; exit 1 }" ^
 "$sh = New-Object -ComObject WScript.Shell;" ^
 "$links = @((Join-Path $env:APPDATA 'Microsoft\Windows\Start Menu\Programs\MeowLify.lnk'), (Join-Path ([Environment]::GetFolderPath('Desktop')) 'MeowLify.lnk'));" ^
 "foreach ($lnk in $links) { $s = $sh.CreateShortcut($lnk); $s.TargetPath = $exe; $s.WorkingDirectory = (Split-Path $exe); $s.IconLocation = ($exe + ',0'); $s.Description = 'MeowLify - your local music'; $s.Save(); Write-Host ('Added a shortcut: ' + $lnk) }"
echo.
echo Done. MeowLify is now in your Start Menu and on your Desktop.
pause