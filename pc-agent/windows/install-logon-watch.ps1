# Install independently of the interactive PC Use task. Set Time to the scheduled acquisition time.
param([Parameter(Mandatory)][ValidatePattern('^([01][0-9]|2[0-3]):[0-5][0-9]$')][string]$Time)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$node = (Get-Command node.exe -CommandType Application -ErrorAction Stop).Source
if (-not (Test-Path (Join-Path $root 'config.json'))) { throw 'Missing DGAP config' }
$check = Join-Path $PSScriptRoot 'check-logon.ps1'
$action = New-ScheduledTaskAction -Execute (Join-Path $PSHOME 'powershell.exe') -Argument "-NoProfile -NonInteractive -File `"$check`" -Node `"$node`"" -WorkingDirectory $root
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 10) -ExecutionTimeLimit (New-TimeSpan -Minutes 5)
$user = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$cred = Get-Credential -UserName $user -Message 'DGAP Windows account for scheduled logon checks'
if ($cred.UserName -ne $user) { throw 'DGAP account mismatch' }
Register-ScheduledTask -TaskName 'DGAP-Logon' -Action $action -Trigger (New-ScheduledTaskTrigger -Daily -At $Time) -Settings $settings -User $user -Password $cred.GetNetworkCredential().Password -RunLevel Limited | Out-Null
