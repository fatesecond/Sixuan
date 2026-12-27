import test from 'node:test'
import assert from 'node:assert/strict'
import {once} from 'node:events'
import {spawn} from 'node:child_process'
import {createServer} from 'node:http'
import {join} from 'node:path'
import {readFileSync} from 'node:fs'
import {settings,checkPublic,probeLocal} from './server-launcher.mjs'
import {app,here,root} from './prepare.mjs'
const base=JSON.parse(readFileSync(join(here,'server-settings.json'),'utf8'))
test('数据目录位于项目内并隔离本机评审数据',()=>{
 assert.equal(settings(base).data,join(root,'ServerData'))
 for(const patch of [{mode:'other'},{port:4193},{port:65536},{port:'4194'},{openBrowser:1},{dataDirectory:'CrossData'},{dataDirectory:'../ServerData'},{dataDirectory:'app/dist'},{dataDirectory:'ServerData/../CrossData'}]){
  assert.throws(()=>settings({...base,...patch}))
 }
})
test('代理页面、会话响应和对应本机请求标记必须全部匹配',async t=>{
 const signal=new AbortController().signal
 let kind='ok'
 t.mock.method(globalThis,'fetch',async url=>{
   const headers={'X-Sixuan-Probe':kind==='stale'?'old':url.searchParams.get('_sixuan_probe')}
   if(kind==='offline')throw Error('offline')
   if(url.pathname==='/')return new Response(kind==='portal'?'登录门户':'<div id="root"></div>',{headers})
   return Response.json(kind==='bad'?{}:{user:null,csrf:''},{headers})
 })
 await checkPublic('https://example.test',signal)
 for(kind of ['stale','offline','portal','bad'])await assert.rejects(checkPublic('https://example.test',signal))
})
test('同端口已有服务时拒绝启动且原服务继续可用',async t=>{
 const s=createServer((req,res)=>res.end('{"ok":true}'))
 s.on('error',()=>{})
 s.listen(base.port,'127.0.0.1')
 try{await once(s,'listening')}catch(e){if(e.code==='EADDRINUSE')return t.skip('端口已有实例');throw e}
 t.after(()=>s.close())
 const child=spawn(process.execPath,[join(here,'server-launcher.mjs')],{cwd:app,env:{...process.env,SIXUAN_NO_OPEN:'1'},windowsHide:true,stdio:'pipe'})
 let output=''
 child.stdout.on('data',b=>{output+=b})
 const [code]=await once(child,'exit')
 assert.equal(code,1)
 assert.match(output,/端口.*正被使用/)
 await probeLocal(base.port,'127.0.0.1',new AbortController().signal)
})
