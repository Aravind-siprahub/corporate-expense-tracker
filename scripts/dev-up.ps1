# Keeps the local backend (port 3001) and the ngrok tunnel running for the phone app and WhatsApp. POC only.
# Run once:  powershell -ExecutionPolicy Bypass -File scripts\dev-up.ps1
# It checks every 20 seconds and restarts whichever one has stopped. Stop it by closing its window or ending the powershell process.
$root = Split-Path -Parent $PSScriptRoot
function Test-Port($p) { [bool](Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue) }
while ($true) {
  if (-not (Test-Port 3001)) {
    Write-Host "$(Get-Date -Format T) starting backend"
    Start-Process cmd.exe -ArgumentList '/c', "npm run dev >> `"$root\.backend-dev.log`" 2>&1" -WorkingDirectory "$root\apps\backend" -WindowStyle Hidden
  }
  if (-not (Get-Process ngrok -ErrorAction SilentlyContinue)) {
    Write-Host "$(Get-Date -Format T) starting ngrok"
    Start-Process ngrok -ArgumentList 'http', '3001' -WindowStyle Hidden
  }
  Start-Sleep 20
}
