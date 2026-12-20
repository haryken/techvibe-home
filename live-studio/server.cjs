const {createServer}=require('node:http'),fs=require('node:fs')
const {TikTokLiveConnection}=require('tiktok-live-connector')
let active=0,starts=0
setInterval(()=>starts=0,60000).unref()
const {WebSocketServer,WebSocket}=require('ws')
const {createHash,createHmac,timingSafeEqual}=require('crypto')
const ownerKey=process.env.STUDIO_ACCESS,account=process.env.STUDIO_USER,endpoint=process.env.STUDIO_MCP
const configured=!!(ownerKey&&account&&endpoint)
const cookie='__Host-studio'
function equal(a,b){
 const x=Buffer.from(a||''),y=Buffer.from(b||'')
 return x.length===y.length&&timingSafeEqual(x,y)
}
function sign(exp){return createHmac('sha256',ownerKey).update('studio:'+exp).digest('hex')}
function authorized(req){
 if(!configured)return false
 const value=(req.headers.cookie||'').split(';').map(x=>x.trim()).find(x=>x.startsWith(cookie+'='))?.slice(cookie.length+1)||''
 const [exp,sig]=value.split('.')
 return Number(exp)>Date.now()&&equal(sig,sign(exp))
}
function originOK(req){return req.headers.origin==='https://'+req.headers.host}
const server=createServer((req,res)=>{
 const path=req.url
 res.setHeader('X-Frame-Options','DENY')
 res.setHeader('Referrer-Policy','no-referrer')
 res.setHeader('Cache-Control','no-store')
 if(path==='/private'&&req.method==='GET')return res.end(authorized(req)?'yes':'no')
 if(path==='/private'&&req.method==='POST'){
 if(!originOK(req)||!configured)return res.writeHead(403).end()
 const key=req.headers['x-studio-key']
 if(!key)return res.writeHead(403).end()
 const clear=key==='logout'
 const viaLink=Date.now()<Number(process.env.STUDIO_LINK_UNTIL)&&equal(createHash('sha256').update(key).digest('hex'),process.env.STUDIO_LINK_HASH)
 if(!clear&&!viaLink&&!equal(key,ownerKey))return res.writeHead(403).end()
 const exp=Date.now()+30*86400000
 res.setHeader('Set-Cookie',cookie+'='+(clear?'':exp+'.'+sign(exp))+'; Secure; HttpOnly; SameSite=Strict; Path=/; Max-Age='+(clear?0:2592000))
 return res.end('ok')
 }
 if(path==='/healthz')return res.end('ok')
 if(path==='/'){
  res.setHeader('Content-Type','text/html; charset=utf-8')
  return res.end(fs.readFileSync('index.html'))
 }
 const id=path==='/private/live'&&authorized(req)?account:path.match(/^\/live\/([a-zA-Z0-9_.]{1,24})$/)?.[1]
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
})
const bridge=new WebSocketServer({noServer:true,maxPayload:131072})
server.on('upgrade',(req,socket,head)=>{
 if(req.url!=='/private/mcp'||!originOK(req)||!authorized(req))return socket.destroy()
 bridge.handleUpgrade(req,socket,head,client=>{
 let peer
 try{peer=new WebSocket(endpoint,{maxPayload:131072,handshakeTimeout:12000})}catch{return client.terminate()}
 const close=()=>{if(peer.readyState<2)peer.terminate();if(client.readyState<2)client.close(1011)}
 peer.on('error',close);client.on('error',close)
 client.on('close',close);peer.on('close',close)
 peer.on('message',msg=>{if(client.readyState===1)client.send(msg.toString())})
 client.on('message',msg=>{if(peer.readyState===1)peer.send(msg.toString())})
 })
})
server.listen(process.env.PORT||3000,'0.0.0.0')
