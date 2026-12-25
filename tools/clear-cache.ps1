taskkill /f /im explorer.exe 2>$null | Out-Null
Start-Sleep -Seconds 2
Remove-Item -Force -ErrorAction SilentlyContinue "$env:LOCALAPPDATA\IconCache.db"
Get-ChildItem -Path "$env:LOCALAPPDATA\Microsoft\Windows\Explorer\" -Filter 'iconcache*' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
Get-ChildItem -Path "$env:LOCALAPPDATA\Microsoft\Windows\Explorer\" -Filter 'thumbcache*' -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
Start-Process explorer.exe
Write-Host 'icon cache cleared'