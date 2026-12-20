const {createServer}=require('node:http'),fs=require('node:fs')
const {TikTokLiveConnection}=require('tiktok-live-connector')
let active=0,starts=0
setInterval(()=>starts=0,60000).unref()
createServer((req,res)=>{
 const path=req.url
 res.setHeader('X-Frame-Options','DENY')
 res.setHeader('Referrer-Policy','no-referrer')
 res.setHeader('Cache-Control','no-store')
 if(path==='/healthz')return res.end('ok')
 if(path==='/'){
  res.setHeader('Content-Type','text/html; charset=utf-8')
  return res.end(fs.readFileSync('index.html'))
 }
 const id=path.match(/^\/live\/([a-zA-Z0-9_.]{1,24})$/)?.[1]
 if(!id||req.headers['sec-fetch-site']==='cross-site')return res.writeHead(404).end()
 if(active>=10||starts>=30)return res.writeHead(429).end()
 starts++; active++
 res.writeHead(200,{'Content-Type':'text/event-stream','X-Accel-Buffering':'no'})
 res.flushHeaders()
 const send=(type,data,name)=>{if(!res.destroyed&&res.writableLength<100000)res.write('data: '+JSON.stringify({type,data,name})+'\n\n')}
 const ping=setInterval(()=>send('ping'),15000)
 const timer=setTimeout(()=>end('timeout'),40000)
 let conn,done=false
 function close(){try{Promise.resolve(conn?.disconnect()).catch(()=>{})}catch{}}
 function end(reason){
  if(done)return
  done=true;active--;clearInterval(ping);clearTimeout(timer)
  if(reason)send('end',reason)
  res.end();close()
 }
 res.on('close',()=>end())
 try{
 conn=new TikTokLiveConnection(id,{processInitialData:false,enableExtendedGiftInfo:true})
 conn.on('error',()=>send('warn'))
 conn.on('disconnected',()=>end('lost'))
 conn.on('streamEnd',()=>end('finished'))
 for(const event of ['chat','member'])conn.on(event,d=>{
 const name=String(d.user?.nickname||d.user?.uniqueId||'Khách').slice(0,50)
 const text=[d.comment,d.comment?.text,d.content?.text,d.content,d.text,d.message?.comment,d.message?.text,d.data?.comment].find(v=>typeof v==='string'&&v.trim())
 if(event==='chat'&&!text)return send('empty',null,name)
 send(event,event==='chat'?text.trim().slice(0,300):'',name)
 })
 const seenGifts=new Set()
 conn.on('gift',d=>{
 const gift=d.gift||{},extra=d.extendedGiftInfo||{}
 if(Number(gift.type??extra.type??d.giftType)===1&&Number(d.repeatEnd)!==1)return
 const id=String(d.common?.msgId||d.msgId||'')
 if(id&&id!=='0'){
 if(seenGifts.has(id))return
 seenGifts.add(id)
 if(seenGifts.size>512)seenGifts.delete(seenGifts.values().next().value)
 }
 const name=String(d.user?.nickname||d.user?.displayId||d.user?.uniqueId||'bạn').slice(0,50)
 const label=String(gift.name||extra.name||d.giftName||'món quà').slice(0,80)
 const count=Number(d.repeatCount)
 send('gift',{label,count:Number.isSafeInteger(count)&&count>0?count:1},name)
 })
 conn.on('roomUser',d=>send('view',Number(d.viewerCount)||0))
 conn.connect().then(()=>{clearTimeout(timer);if(done)close();else send('ready')}).catch(()=>end('failed'))
 }catch{end('failed')}
}).listen(process.env.PORT||3000,'0.0.0.0')
