// Exercise the same API on both runtimes using only a temporary panel and local Emby stub.
import assert from 'node:assert/strict'
import {spawn,spawnSync} from 'node:child_process'
import {once} from 'node:events'
import {mkdtemp,rm} from 'node:fs/promises'
import {createServer} from 'node:http'
import {tmpdir} from 'node:os'
import {resolve,join} from 'node:path'
import {setTimeout as wait} from 'node:timers/promises'

const cwd=await mkdtemp(join(tmpdir(),'panel-compat-'))
const host='127.0.0.1'
let sessions=[]
const member={Id:'member1',Name:'member',Policy:{}}
const template={Id:'template',Name:'template',Policy:{IsAdministrator:false}}
const mock=createServer((req,res)=>{
  const path=req.url.split('?')[0]
  const result={'/emby/System/Info':{ServerName:'Mock',Version:'1.0',OperatingSystem:'test'},
    '/emby/Sessions':sessions,
    '/emby/Users':[template],'/emby/Users/template':template,
    '/emby/Users/New':member,'/emby/Users/member1':member,'/emby/Users/AuthenticateByName':{User:member},
    '/emby/Items':{Items:[],TotalRecordCount:0}}[path] ?? []
  res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(result))
})
mock.listen(0,host)
await once(mock,'listening')
const baseUrl=`http://${host}:${mock.address().port}`
const binary=resolve(process.argv[2] || `apps/server-rs/target/release/emby-manager${process.platform==='win32'?'.exe':''}`)
const credentials={username:'test-admin',password:'test-password'}
let child,origin,cookie=''
async function stop(){
  if(child?.exitCode===null && !child.signalCode){const closed=once(child,'exit');child.kill();await closed}
}
async function start(dir,preview=false){
  await stop()
  const socket=createServer().listen(0,host)
  await once(socket,'listening')
  const port=socket.address().port
  await new Promise(done=>socket.close(done))
  origin=`http://${host}:${port}`
  const env={...process.env,HOST:host,PORT:String(port),DATA_DIR:join(cwd,dir),ADMIN_PASSWORD:'',ADMIN_USER:'',
    EMBY_API_KEY:'test-only',EMBY_BASE_URL:baseUrl,EMBY_TEMPLATE_USER:'',TMDB_API_KEY:'',TMDB_READ_TOKEN:'',
    EMBY_PUBLIC_URL:'',COOKIE_SECURE:'0',LOG_LEVEL:'error',SESSION_DAYS:'7',NO_PROXY:host}
  child=spawn(binary,preview?['--local-preview']:[],{cwd,env,stdio:['ignore','ignore','inherit']})
  for(let i=0;i<100 && child.exitCode===null;i++){
    try{if((await fetch(origin+'/api/health')).ok)return}catch{}
    await wait(100)
  }
  throw Error('panel startup failed')
}
async function api(path,body,status=200){
  const headers={cookie}
  const form=body instanceof FormData
  if(body&&!form)headers['content-type']='application/json'
  const res=await fetch(origin+'/api/'+path,{method:body?'POST':'GET',headers,body:form?body:JSON.stringify(body)})
  const data=await res.text()
  assert.equal(res.status,status,`${path} ${res.status}: ${data.slice(0,180)}`)
  if(res.headers.has('set-cookie'))cookie=res.headers.get('set-cookie').split(';')[0]
  return JSON.parse(data)
}
async function snapshot(){
  const result={}
  for(const path of ['me','admin/me','admin/users','admin/overview','admin/settings','admin/requests','admin/plays','tmdb/status','admin/library','admin/dashboard'])result[path]=await api(path)
  return result
}
try{
  await start('existing')
  assert.equal((await api('setup/status')).needsSetup,true)
  await api('setup',{...credentials,baseUrl,apiKey:'test-only'})
  const invite=await api('admin/invites',{maxUses:1,note:'migration'})
  const before=await snapshot()
  await start('existing')
  assert.deepEqual(await snapshot(),before)
  assert.equal((await api('invites/'+invite.code)).remaining,1)
  await api('logout',{})
  assert.equal((await api('me')).loggedIn,false)
  assert.equal((await api('login',credentials)).role,'admin')
  const hook=await api('admin/webhook')
  const form=new FormData()
  form.set('data',JSON.stringify({Event:'playback.start',User:member,Item:{Id:'1',Type:'Movie',Name:'Film'},Session:{Id:'s1'}}))
  assert.equal((await api('emby/webhook?key='+hook.token,form)).event,'playback.start')
  const playback=(event,extra={})=>api('emby/webhook?key='+hook.token,{
    Event:'playback.'+event,User:member,Item:{Id:'1',Type:'Movie',Name:'Film',RunTimeTicks:6000000000},
    Session:{Id:'s1',PlayState:{PositionTicks:0}},...extra})
  sessions=[{Id:'s1',UserId:member.Id,NowPlayingItem:{Id:'1'},PlayState:{IsPaused:true,PositionTicks:900000000}}]
  await playback('pause')
  sessions=[]
  assert.equal((await api('admin/plays')).items[0].positionSec,90)
  await playback('pause',{PlaybackInfo:{PositionTicks:'1200000000'}})
  assert.equal((await api('admin/plays')).items[0].positionSec,120)
  await playback('unpause')
  assert.equal((await api('admin/plays')).items[0].positionSec,120)
  await playback('pause',{PositionTicks:1500000000})
  await playback('stop')
  const history=await api('admin/plays')
  assert.equal(history.items.length,1)
  assert.equal(history.items[0].positionSec,150)
  assert.equal(history.items[0].percent,25)
  assert.ok(history.rows[0].ended_at)
  await api('register',{code:invite.code,username:'member',password:'test-password'})
  await api('invites/'+invite.code,undefined,410)
  assert.equal((await api('login',{username:'member',password:'test-password'})).role,'member')
  assert.equal((await api('me/plays')).items[0].positionSec,150)
  await start('existing',true)
  await api('login',credentials)
  await api('admin/invites',{},405)
  cookie=''
  await start('fresh')
  assert.equal((await api('setup/status')).needsSetup,true)
  await api('setup',{...credentials,baseUrl,apiKey:'test-only'})
  await api('setup',credentials,409)
  assert.equal((await api('me')).role,'admin')
  assert.match(await (await fetch(origin+'/dashboard')).text(),/<html/i)
  assert.ok((await fetch(origin+'/main.js')).headers.get('content-type').includes('javascript'))
  const probe=()=>spawnSync(binary,['--healthcheck'],{cwd,env:{...process.env,PORT:new URL(origin).port},timeout:10000}).status
  assert.equal(probe(),0)
  await stop()
  assert.equal(probe(),1)
  console.log('Rust compatibility smoke passed')
}finally{await stop();mock.close();await rm(cwd,{recursive:true,force:true,maxRetries:3})}
