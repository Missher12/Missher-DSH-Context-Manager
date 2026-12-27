// Host network isolation for the test process. The only TCP target is loopback.
const {Socket}=require('node:net')
// rc.3 uses one package- and uid-specific native socket during normal Web startup.
// Keep every outbound network request restricted to loopback.
const {join}=require('node:path')
const fs=require('node:fs')
const crypto=require('node:crypto')
const nativeDir=join(process.env.SDK,'node_modules/@deepseek-ai/dsh-cua-macos/native/bin/darwin-'+process.arch)
let helperSocket
if(fs.existsSync(join(nativeDir,'current.json'))){
  const {bundle}=JSON.parse(fs.readFileSync(join(nativeDir,'current.json')))
  if(!/^[a-f0-9]{64}$/.test(bundle))throw Error('Invalid runtime receipt')
  const helper=join(nativeDir,bundle,'DSH Computer Use.app/Contents/MacOS/dsh-cua-native')
  const key=crypto.createHash('sha256').update(fs.readFileSync(helper)).digest('hex')
  helperSocket='/tmp/dsh-cua-'+process.getuid()+'/'+key+'.sock'
}
const connect=Socket.prototype.connect
Socket.prototype.connect=function(...args){
 const a=Array.isArray(args[0])?args[0]:args, options=a[0]
 const host=typeof options==='object'?options.host??options.hostname:a[1]
 const file=typeof options==='string'&&options.startsWith('/')?options:options?.path
 if(file && file===helperSocket){
   fs.writeFileSync(join(process.env.TEST_ROOT,'local-transport.json'),JSON.stringify({nativeSocketMatched:true,network:'loopback-only'}))
 }
 if(file ? !(file.startsWith(process.env.TEST_ROOT+'/')||file===helperSocket) : !['127.0.0.1','::1','localhost'].includes(host)){
   throw Object.assign(new Error('Offline test scope'),{code:'ENETUNREACH'})
 }
 return connect.apply(this,args)
}
const webFetch=globalThis.fetch
globalThis.fetch=async function(request,...args){
 const u=new URL(typeof request==='string'?request:request.url??request.href)
 if(!['127.0.0.1','[::1]','localhost'].includes(u.hostname)) throw new Error('Offline test scope')
 return webFetch.call(this,request,...args)
}
