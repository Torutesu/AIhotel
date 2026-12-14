# 毎日の送信をタスクスケジューラに登録する（PMS の夜間バッチと、Codex の CSV 出力の後の時刻にする — 運用手順書 §9.1）。
#   powershell -ExecutionPolicy Bypass -File windows\install-task.ps1 -Time 05:30
# 止めるとき（緊急停止 — 運用手順書 §9.5）: windows\stop.ps1
param(
  [string]$Time = "05:30",
  [string]$TaskName = "RevstAgent",
  [string]$AgentDir = (Split-Path -Parent $PSScriptRoot)
)
$ErrorActionPreference = "Stop"

$node = (Get-Command node -ErrorAction Stop).Source
$script = Join-Path $AgentDir "revst-agent.mjs"
$config = Join-Path $AgentDir "config.json"
if (-not (Test-Path $config)) { Write-Error "config.json がありません（config.example.json をコピーして作ってください）" }

$action = New-ScheduledTaskAction -Execute $node -Argument "`"$script`" run --config `"$config`"" -WorkingDirectory $AgentDir
$trigger = New-ScheduledTaskTrigger -Daily -At $Time
# 二重起動はプログラム側でも防ぐが、タスク側でも重ねない。2時間で打ち切る
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Hours 2) -StartWhenAvailable -RestartCount 2 -RestartInterval (New-TimeSpan -Minutes 30)
# 資格情報マネージャーを読むため、登録したユーザーで動かす（ログオンしていなくても動く）
$user = "$env:USERDOMAIN\$env:USERNAME"
$cred = Get-Credential -UserName $user -Message "タスクを動かす Windows ユーザーのパスワード（ログオンしていなくても動かすため）"
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Settings $settings -User $user -Password $cred.GetNetworkCredential().Password -RunLevel Limited -Force | Out-Null
Write-Host "タスク「$TaskName」を毎日 $Time に登録しました。すぐ試すとき: Start-ScheduledTask -TaskName $TaskName"
