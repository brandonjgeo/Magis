# Runs GIS Pro Enterprise as a Windows service with the built-in Task Scheduler (no extra software):
# it starts when the server starts, under a service account, and restarts if it stops.
# From the enterprise folder, in an elevated PowerShell, after `npm ci; npm run build`:
#   .\deploy\install-windows-service.ps1 -DataDir D:\GISProData
param(
  [string]$DataDir = "C:\ProgramData\GISProEnterprise",
  [int]$Port = 8790,
  [switch]$BehindProxy
)
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node).Source
New-Item -ItemType Directory -Force $DataDir | Out-Null
$host_ = if ($BehindProxy) { "127.0.0.1" } else { "0.0.0.0" }
$args_ = "`"$here\server\server.mjs`" --host $host_ --port $Port --data `"$DataDir`"" + $(if ($BehindProxy) { " --trust-proxy" } else { "" })
$action = New-ScheduledTaskAction -Execute $node -Argument $args_ -WorkingDirectory $here
$trigger = New-ScheduledTaskTrigger -AtStartup
$settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable
$principal = New-ScheduledTaskPrincipal -UserId "NT AUTHORITY\NETWORK SERVICE" -LogonType ServiceAccount
icacls $DataDir /grant "NETWORK SERVICE:(OI)(CI)M" | Out-Null
Register-ScheduledTask -TaskName "GIS Pro Enterprise" -Action $action -Trigger $trigger -Settings $settings -Principal $principal -Force | Out-Null
Start-ScheduledTask -TaskName "GIS Pro Enterprise"
if (-not $BehindProxy) { New-NetFirewallRule -DisplayName "GIS Pro Enterprise" -Direction Inbound -Protocol TCP -LocalPort $Port -Action Allow -ErrorAction SilentlyContinue | Out-Null }
Write-Host "GIS Pro Enterprise is running on port $Port, with its data in $DataDir."
