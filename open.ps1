# Opens the Consult Room as its own app window: starts the server in the background if it isn't running, then opens
# the window (Edge or Chrome in app mode; the default browser if neither is installed).
# With -Stop, asks the server to stop its assistants and close. Run through start.cmd and stop.cmd in this folder.
param([switch]$Stop)

$Here = Split-Path -Parent $MyInvocation.MyCommand.Path
$Port = 4545
$Url = "http://127.0.0.1:$Port"

function Test-Up {
  try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "$Url/api/rooms" | Out-Null; $true } catch { $false }
}

function Show-Message([string]$Text) {
  Add-Type -AssemblyName PresentationFramework
  [System.Windows.MessageBox]::Show($Text, "Consult Room") | Out-Null
}

function Get-Listeners {
  Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess -Unique
}

if ($Stop) {
  $wasUp = [bool](Get-Listeners)
  # Ask first, so the server can stop the assistants it started and close cleanly.
  try { Invoke-WebRequest -UseBasicParsing -TimeoutSec 3 -Method Post -ContentType "application/json" -Body "{}" "$Url/api/shutdown" | Out-Null } catch {}
  $deadline = (Get-Date).AddSeconds(4)
  while ((Get-Listeners) -and (Get-Date) -lt $deadline) { Start-Sleep -Milliseconds 200 }
  # A copy still holding the port (an older one that doesn't know how to close) is ended the hard way.
  # Only Node is ever ended: if some other program has taken the port, it is left alone.
  foreach ($id in Get-Listeners) {
    $proc = Get-Process -Id $id -ErrorAction SilentlyContinue
    if ($proc -and $proc.ProcessName -eq "node") { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
  }
  Show-Message $(if ($wasUp) { "Consult Room stopped." } else { "Consult Room wasn't running." })
  exit
}

if (-not (Test-Up)) {
  $node = (Get-Command node -ErrorAction SilentlyContinue).Source
  if (-not $node) { Show-Message "Node.js isn't installed, so the Consult Room can't start."; exit 1 }
  Start-Process -FilePath $node -ArgumentList "server.mjs" -WorkingDirectory $Here -WindowStyle Hidden
  $deadline = (Get-Date).AddSeconds(15)
  while (-not (Test-Up)) {
    if ((Get-Date) -gt $deadline) { Show-Message "The Consult Room didn't start. Try: node server.mjs in this folder to see why."; exit 1 }
    Start-Sleep -Milliseconds 300
  }
}

# Its own window, without tabs or an address bar.
$browsers = @(
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)
$browser = $browsers | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
if ($browser) { Start-Process -FilePath $browser -ArgumentList "--app=$Url" } else { Start-Process $Url }
