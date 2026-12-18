# DGAP の通知メール

本番のバックエンドだけに `MAIL_DRIVER=dgap-smtp` を設定する。通常の `smtp` は招待やパスワードの再発行にも使うため、DGAPだけに必要な場合は選ばない。宛先は `DGAP_SETTINGS` のテナントと施設の両方が一致する設定に限定する。未設定時にほかの通知先へ転送しない。

## Cloudflare Email Sending

1. 対象の送信ドメインと差出人を確認する。アカウントを限定した Email Sending 編集権限だけの専用トークンを使う。値をリポジトリ、引数、作業ログに残さない。
2. [公式SMTP設定](https://developers.cloudflare.com/email-service/api/send-emails/smtp/) に合わせて SMTP_HOST は smtp.mx.cloudflare.net、SMTP_PORT は 465、SMTP_SECURE は true、SMTP_USER は api_token とする。MAIL_FROM は承認された差出人。SMTP_PASS は本番の保護された設定から供給する。
3. 東京のアプリ用セキュリティグループの送信だけを cloudflare-smtp.json で追加する。DNSで解決されるIPv4が許可した3件から変わると送信できなくなるため、変更時は承認済みの宛先を再確認する。TLSのホスト名検証を維持する。
4. 本番の設定と同じ条件でSMTP認証を確認後、バックエンドを再起動しヘルスチェックを確認する。変更を戻す場合はメール専用の設定を読み込み対象から外して以前のドライバーに戻す。
5. 試験では障害レコードを作らず、対象施設を照合し、登録先に個別の確認番号を付けて sendOpsNotice に dgapMailer と単一の宛先を渡す。webhookUrl は空文字にする。送信受付、配信結果、受信箱での確認を分ける。受付不明のまま再送しない。

この設定で電源断や回線断中に端末から報告することはできない。未着監視と併用する。
