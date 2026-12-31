const net=require('node:net')
const server=net.createServer(local=>{
 const remote=net.connect(443,'api.anthropic.com')
 const end=()=>{local.destroy();remote.destroy()}
 for(const s of [local,remote]){s.setTimeout(150000,end);s.on('error',end);s.on('close',end)}
 local.pipe(remote).pipe(local)
})
server.maxConnections=16
server.listen(29443,'127.0.0.1')
