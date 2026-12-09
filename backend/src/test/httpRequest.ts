import type { Server } from 'node:http'
import { createRequire } from 'node:module'

const request: typeof import('supertest') = createRequire(import.meta.url)('supertest')

// Supertest 7は待受がIPv6でも127.0.0.1へ接続する。このMacでは同じポートの
// IPv4ループバックで待ち受ける別アプリに届き、404/401/非HTTP応答が混入した。
// IPv6で起動したサーバーにはIPv6ループバックで接続し、起動・closeは標準に任せる。
// URLを直接渡すリクエストとIPv4で起動済みのサーバーは変更しない。
type LocalTestPrototype = {
  serverAddress(app: Server, path: string): string
}
const prototype = request.Test.prototype as unknown as LocalTestPrototype
const serverAddress = prototype.serverAddress
prototype.serverAddress = function (app, path) {
  const url = serverAddress.call(this, app, path)
  const address = app.address()
  return address && typeof address !== 'string' && address.family === 'IPv6'
    ? url.replace('://127.0.0.1:', '://[::1]:')
    : url
}

export default request
