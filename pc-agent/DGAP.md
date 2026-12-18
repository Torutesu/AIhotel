# DGAP（Data Gatherer APp）

DGAP は PMS・CM データ自動取得アプリの名称。既存の revst-agent.mjs、Windows 資格情報名、送信先は維持する。

予約明細の segment は個人 INDIVIDUAL・団体 GROUP。団体のみ groupType と groupCode を送る。ALL はレブストが集計するため送らない。区分不明は未確認とし個人に置換しない。revenue は全室・全泊の室料売上。月またぎは宿泊数で按分。室料なしはADR・構成比の対象外。構成比の分母は区分未確認を含む室料判明分の室泊数。

## Windowsの監視

1. 現地でDGAPの操作ユーザーにログオンし、設定と施設照合を完了する。PCのタイムゾーンを確認する。
2. Windows PowerShell 5.1 で windows/install-logon-watch.ps1 -Time HH:mm を実行する。HH:mm は実際の取得開始時刻。タスク登録画面で本人がWindowsパスワードを入力する。標準権限で動かし、パスワード変更時は再登録する。
3. 監視専用タスク DGAP-Logon はバッチログオンで動作し、同じユーザーの対話ログオンを調べる。Windowsの名前やSIDを送らず、施設照合後に実行報告APIへ状態のみを送る。画面ロック・RDP切断はログオフとは区別する。画面操作可否や更新プログラムが原因かは判定しない。
4. 管理者がサーバー設定 DGAP_SETTINGS に施設ごとの tenantId、hotelId、individualPricing、emails（アコモス・Select、将来は現地担当者の承認済み宛先）をJSON配列で登録する。メール配信には送信可能なメールドライバが必要。未登録時は管理画面にのみ記録する。
5. テスト環境で通常ログオン、再起動後未ログオン、再ログオン後の順に確認する。再ログオン後は Start-ScheduledTask -TaskName DGAP-Logon で監視を再実行し、取得を別途再実行する。通信断・電源断では即時報告できないため、サーバーの未着監視も併用する。通知本文には個人情報を載せない。
