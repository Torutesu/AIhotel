# DGAP の通知メール

本番のバックエンドだけに `MAIL_DRIVER=dgap-smtp` を設定する。通常の `smtp` は招待やパスワードの再発行にも使うため、DGAPだけに必要な場合は選ばない。宛先は `DGAP_SETTINGS` のテナントと施設の両方が一致する設定に限定する。未設定時にほかの通知先へ転送しない。

## Cloudflare Email Sending

1. 対象の送信ドメインと差出人を確認する。アカウントを限定した Email Sending 編集権限だけの専用トークンを使う。値をリポジトリ、引数、作業ログに残さない。
2. [公式SMTP設定](https://developers.cloudflare.com/email-service/api/send-emails/smtp/) に合わせて SMTP_HOST は smtp.mx.cloudflare.net、SMTP_PORT は 465、SMTP_SECURE は true、SMTP_USER は api_token とする。MAIL_FROM は承認された差出人。SMTP_PASS は本番の保護された設定から供給する。
3. 東京のアプリ用セキュリティグループの送信だけを cloudflare-smtp.json で追加する。DNSで解決されるIPv4が許可した3件から変わると送信できなくなるため、変更時は承認済みの宛先を再確認する。TLSのホスト名検証を維持する。
4. 本番の設定と同じ条件でSMTP認証を確認後、バックエンドを再起動しヘルスチェックを確認する。変更を戻す場合はメール専用の設定を読み込み対象から外して以前のドライバーに戻す。
5. 試験では障害レコードを作らず、対象施設を照合し、登録先に個別の確認番号を付けて sendOpsNotice に dgapMailer と単一の宛先を渡す。webhookUrl は空文字にする。送信受付、配信結果、受信箱での確認を分ける。受付不明のまま再送しない。

この設定で電源断や回線断中に端末から報告することはできない。未着監視と併用する。

## 招待と一時パスワードの再発行を追加する場合

`MAIL_DRIVER=dgap-smtp` のまま、本番APIでのみ `ACCOUNT_MAIL_ENABLED=true` を明示する。既定は無効。DGAPの宛先は変わらず、一般の運用通知は無効のまま。差出人は `MAIL_FROM`。招待時に初期パスワードを手入力した場合はメールを送らない。送信失敗時は管理者に一度だけ表示する。既存の招待は自動再送しない。

2027-01-01 東京本番で設定。revest-backend の 998-account-mail.conf が /etc/revest/account-mail を読む。切戻しは同ファイルのフラグを false にしてAPIを再起動し、readyz と DGAP の有効状態を確認する。再配備時もフラグを維持すること。

認証・招待・施設分離等の隔離試験96件、型検査と変更箇所のlint合格。本番で変更3ファイルのビルド一致、readyz 200、一般通知無効、DGAPとアカウントメール有効を確認。認証情報を含まないテストメールを accountMailer で運営用Gmailに送り、受信トレイで照合。施設側の受信は未検証。

### 2027-01-01 再発行と通信制限の修正

- 東京本番では cloudflare-smtp.json と同時に 999-account-smtp-egress.conf を /etc/systemd/system/revest-backend.service.d/ に配置する。daemon-reload と API 再起動後に IPAddressDeny=any の維持、3件の追加、readyz、実サービスからの送信を確認。DNS 変更時は両方を更新する。単発プロセスでの送信成功だけでは検証にならない。
- 新規招待の送信失敗時は作成済みアカウントの手渡し表示が残る。既存ユーザーの再発行は別扱いで、SMTP未設定・拒否・タイムアウトの場合は変更を取り消す。自動再送しない。手渡しは運営管理者が対象施設を指定した場合のみ。SMTP受付後のバウンスや迷惑メール判定は同期判定できない。
- 本番APIの制限を再現したTLS試験は変更前に4秒で打ち切り、変更後はTLS1.3成功。本番で新規テストユーザー宛の招待は EENVELOPE。テスト宛の確認送信で RCPT TO 550 5.7.1（確認済み宛先限定）を確認。任意の新規宛先への配信には送信元アカウント側の契約変更が必要。既存の確認済み宛先への到達で代用しない。
- ローカルの隔離PostgreSQLで変更前はSMTP拒否時に200。修正後、アカウント運用・ホテル分離・メールの41件に合格。APIビルド、型検査、対象lint合格。東京本番の4ファイルのハッシュ一致、readyz成功。
