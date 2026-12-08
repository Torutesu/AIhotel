// DB の接続情報を分けて受け取り、DATABASE_URL を組み立てて標準出力に書く（#139）。
//
// AWS では RDS のパスワードを Secrets Manager で自動ローテーションする。そのシークレットは
// ユーザー名・パスワード・ホストなどを別々のキーで持つので、ECS のタスク定義でキーごとに環境変数へ渡し、
// コンテナの入口（entrypoint.sh）でここを呼んで DATABASE_URL にする。API・migrate・ジョブのどれでも同じになる。
//
//   DB_HOST（必須）・DB_USERNAME（必須）・DB_PASSWORD（必須）・DB_NAME（必須）
//   DB_PORT（既定 5432）
//   DB_URL_PARAMS（既定 schema=public&sslmode=require）: 接続文字列の ? 以降
//
// ユーザー名とパスワードは URL 用にエンコードする（RDS が作るパスワードには記号が入る）。
// 値は標準出力にだけ書き、ログには出さない。足りない値があれば終了コード 64 で止める。

const env = process.env
const missing = ['DB_HOST', 'DB_USERNAME', 'DB_PASSWORD', 'DB_NAME'].filter((key) => !env[key])
if (missing.length > 0) {
  process.stderr.write(`[database-url] DATABASE_URL を組み立てられません。未設定: ${missing.join(', ')}\n`)
  process.exit(64)
}

const port = env.DB_PORT || '5432'
if (!/^\d{1,5}$/.test(port)) {
  process.stderr.write('[database-url] DB_PORT は数字で指定してください\n')
  process.exit(64)
}

const params = env.DB_URL_PARAMS ?? 'schema=public&sslmode=require'
const userinfo = `${encodeURIComponent(env.DB_USERNAME)}:${encodeURIComponent(env.DB_PASSWORD)}`
const url = `postgresql://${userinfo}@${env.DB_HOST}:${port}/${encodeURIComponent(env.DB_NAME)}${params ? `?${params}` : ''}`
process.stdout.write(url)
