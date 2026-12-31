import {listActiveHotelsForJobService} from './dist/services/hotelsService.js'
import {runAgentForHotel} from './dist/services/externalSignals/agent/step.js'
import {createAgentClient} from './dist/services/externalSignals/agent/collect.js'
import {prisma} from './dist/lib/prisma.js'
import {config} from './dist/lib/config.js'
try {
 const h=(await listActiveHotelsForJobService()).find(h=>h.tenantId==='prod-haimurubushi' && h.id==='prod-haimurubushi-v68075')
 if (!h || !h.address || config.EXTERNAL_AGENT_INTERVAL_DAYS<7 || config.EXTERNAL_AGENT_MAX_SEARCHES>8) throw Error()
 const recent=await prisma.externalAgentRun.count({where:{hotelId:h.id,startedAt:{gte:new Date(Date.now()-31*86400000)}}})
 const due=recent<5
 if(process.argv[2]==='--check') console.log('eligible',!!h,'runs31',recent,'dueByBudget',due)
 else if(!due) console.log('monthly limit reached')
 else {
  const client=createAgentClient({maxRetries:0,timeoutMs:120000})
  if (!client) throw Error()
  let calls=0,total=0
  const guarded={create:async params=>{
   if(++calls>3 || total>=60000)throw Error('run budget reached')
   const response=await client.create({...params,max_tokens:8000})
   total+=response.usage.input_tokens+response.usage.output_tokens
   return response
  }}
  const status=await runAgentForHotel(guarded,h)
  console.log('collection',status,'requests',calls,'tokens',total)
  if(status==='failed') process.exitCode=1
 }
} catch { console.error('external check failed');process.exitCode=1 } finally {await prisma.$disconnect()}
