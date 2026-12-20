# Waits until this session's token count reaches a line, then exits (the app then wakes the session).
# Usage (run in background): powershell -NoProfile -ExecutionPolicy Bypass -File <this> -Id <CLI session id> -Line 600000
# The numbers are written by the progress panel mod. Start it again with the next line after it fires.
param([Parameter(Mandatory = $true)][string]$Id, [int]$Line = 600000)
$f = Join-Path $env:USERPROFILE ".claude\mods\progress-panel\tokens\$Id.json"
$missing = 0
while ($true) {
  $t = $null
  try { $t = [int]((Get-Content $f -Raw -Encoding utf8 -ErrorAction Stop | ConvertFrom-Json).tokens); $missing = 0 } catch { $missing++ }
  if ($null -ne $t -and $t -ge $Line) { "TOKENS $t reached $Line at $(Get-Date -Format HH:mm)"; exit 0 }
  if ($missing -ge 30) { "NO TOKEN FILE for 30 minutes: $f"; exit 2 }
  Start-Sleep -Seconds 60
}
