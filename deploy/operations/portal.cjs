'use strict'
const http = require('node:http')
const fs = require('node:fs')
const { createPublicKey } = require('node:crypto')
const jwt = require("../../backend/node_modules/jsonwebtoken")

function verifier({ team, audience, operators }, request = fetch) {
  if (!/^[a-z0-9-]{1,63}$/.test(team) || !/^[a-f0-9]{64}$/.test(audience) ||
      !Array.isArray(operators) || operators.length !== 2 || new Set(operators).size !== 2 ||
      !operators.every(s => /^[a-z0-9._+-]+@[a-z0-9.-]+$/.test(s))) throw Error('invalid policy')
  const issuer = 'https://' + team + '.cloudflareaccess.com'
  let keys = [], until = 0
  return async token => {
    const kid = jwt.decode(token, { complete: true })?.header?.kid
    if (!kid || typeof kid !== 'string') throw Error('missing kid')
    if (Date.now() >= until) {
      const res = await request(issuer + '/cdn-cgi/access/certs', { redirect:'error', signal:AbortSignal.timeout(4000) })
      if (!res.ok) throw Error('certs')
      keys = (await res.json()).keys
      until = Date.now() + 60000
    }
    const key = keys.find(k => k.kid === kid && k.kty === 'RSA')
    if (!key) throw Error('unknown key')
    const claims = jwt.verify(token, createPublicKey({key,format:'jwk'}), {algorithms:['RS256'],issuer,audience})
    if (claims.type !== 'app' || !claims.sub || !Number.isInteger(claims.exp) || !operators.includes(claims.email)) throw Error('identity')
    return operators.indexOf(claims.email)+1
  }
}
function page(health, events) {
  const time = t => new Date(t).toLocaleString('ja-JP',{timeZone:'Asia/Tokyo'})
  const rows = events.map(e=>'<tr><td>'+time(e.time)+'</td><td>運営 '+e.actor+'</td><td>稼働状況を確認</td></tr>').join('')
  return '<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>レブスト｜運営</title><style>body{background:#101112;color:#f2f3f5;font:16px/1.7 system-ui;margin:6vh auto;padding:0 5%;max-width:880px}header{display:flex;justify-content:space-between}a{color:#acf}section{padding:20px;background:#1b1e21;border-radius:14px}strong{font-size:24px;color:'+(health?'#82dfb7':'#ffc988')+'}table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:10px;border-bottom:1px solid #363b40}p,th{color:#b6c0c7}h2{margin-top:36px}</style><header><b>レブスト　運営</b><a href="/cdn-cgi/access/logout">ログアウト</a></header><h1>稼働状況</h1><section><strong>'+(health?'API・データベース正常':'正常稼働を確認できません')+'</strong><p>確認日時　'+time(Date.now())+'（日本時間）</p><a href="/">再確認</a></section><h2>運営画面の閲覧履歴</h2><p>直近20件・日本時間</p><table><tr><th>日時</th><th>担当</th><th>操作</th></tr>'+rows+'</table><p>この画面から施設の予約・料金データを参照、変更することはできません。</p></html>'
}
function handler(authenticate, readHealth, record) {
  return async (req,res) => {
    res.setHeader('Cache-Control','private, no-store')
    res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'")
    res.setHeader('X-Content-Type-Options','nosniff')
    res.setHeader('Referrer-Policy','no-referrer')
    if (req.headers.host!=='admin.revenewstream.com' || req.method!=='GET' || req.url!=='/') return res.writeHead(404).end()
    let actor
    try { actor = await authenticate(req.headers['cf-access-jwt-assertion']) }
    catch { return res.writeHead(403).end() }
    try {
      const events=record({actor,time:Date.now()})
      const health = await readHealth().catch(()=>false)
      res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(page(health,events))
    } catch { res.writeHead(503).end() }
  }
}
if (require.main === module) {
  const auth=verifier(JSON.parse(fs.readFileSync('/etc/revest-ops/policy.json','utf8')))
  const log='/var/lib/revest-ops/audit.jsonl'
  const record=event=>{
    fs.appendFileSync(log,JSON.stringify(event)+'\n',{mode:0o600,flush:true})
    const fd=fs.openSync(log,'r')
    try {
      const size=fs.fstatSync(fd).size
      const buf=Buffer.alloc(Math.min(4096,size))
      fs.readSync(fd,buf,0,buf.length,size-buf.length)
      return buf.toString().trim().split('\n').slice(-20).reverse().map(line=>{
        const e=JSON.parse(line)
        if(![1,2].includes(e.actor)||!Number.isInteger(e.time))throw Error()
        return e
      })
    } finally {fs.closeSync(fd)}
  }
  const health=async()=>{
    const r=await fetch('http://127.0.0.1:3001/readyz',{redirect:'error',signal:AbortSignal.timeout(3000)})
    const data=(await r.json()).data
    return r.ok && data?.services?.api==='healthy' && data?.services?.database==='healthy'
  }
  http.createServer(handler(auth,health,record)).listen(3011,'127.0.0.1')
}
module.exports={verifier,handler}
