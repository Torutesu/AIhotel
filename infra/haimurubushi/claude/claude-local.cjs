// Preserve TLS hostname verification and SNI. Only the TCP destination changes.
const tls=require('node:tls')
const connect=tls.connect
tls.connect=function(opts,...rest){
 if(opts && typeof opts==='object' && opts.host==='api.anthropic.com' && Number(opts.port)===443){
  opts={...opts,host:'127.0.0.1',port:29443,servername:'api.anthropic.com',rejectUnauthorized:true}
 }
 return connect.call(this,opts,...rest)
}
