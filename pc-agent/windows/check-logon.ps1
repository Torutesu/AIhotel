# Run under the same Windows account as the interactive DGAP operator, using a batch logon.
param([Parameter(Mandatory)][string]$Node)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$state = 'unknown'
try {
  $sid = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  $sessions = @(Get-CimInstance -ClassName Win32_LogonSession -Filter 'LogonType=2 OR LogonType=10 OR LogonType=11 OR LogonType=12')
  $found = $false
  foreach ($session in $sessions) {
    $owners = @(Get-CimAssociatedInstance -InputObject $session -Association Win32_LoggedOnUser)
    if ($owners.SID -contains $sid) { $found = $true; break }
  }
  $state = if ($found) { 'present' } else { 'absent' }
} catch { $state = 'unknown' }
& $Node (Join-Path $root 'revst-agent.mjs') logon $state --config (Join-Path $root 'config.json')
exit $LASTEXITCODE
