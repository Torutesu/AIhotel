import { readFileSync } from 'node:fs'
import { ZodError } from 'zod'
import { reconcileChannels } from '../services/channelReconciliation.js'

const [, , tenant, hotel, path] = process.argv
try {
  if (!tenant || !hotel || !path) throw Error('対象テナント、施設、入力JSONを指定してください')
  const source: unknown = JSON.parse(readFileSync(path, 'utf8'))
  console.log(JSON.stringify(reconcileChannels(tenant, hotel, source), null, 2))
} catch (error) {
  // 入力値やファイルの内容をエラーに出さない。
  if (error instanceof ZodError) console.error('形式エラー', error.issues.map(issue => issue.path.join('.')))
  else if (error instanceof Error && error.constructor === Error && !('code' in error)) console.error(error.message)
  else console.error('入力を読み取れません')
  process.exitCode = 1
}
