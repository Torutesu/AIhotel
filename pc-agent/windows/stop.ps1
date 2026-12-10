# 緊急停止（運用手順書 §9.5）。送信のタスクを無効にする。再開は Enable-ScheduledTask -TaskName RevstAgent
param([string]$TaskName = "RevstAgent")
Disable-ScheduledTask -TaskName $TaskName | Out-Null
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Write-Host "タスク「$TaskName」を止めました（無効にしました）。ためた未送信のデータは C:\revst\state\outbox に暗号化して残っています"
