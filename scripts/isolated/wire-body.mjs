import fs from 'node:fs'
import {createHash} from 'node:crypto'
import assert from 'node:assert/strict'
const corpus=new Map(),checks=[]
export async function readRequest(req) {
 const parts=[]
 for await (const chunk of req) parts.push(chunk)
 const raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(parts))
 const legacy=parts.map(x=>x.toString('utf8')).join('')
 const data=JSON.parse(raw)
 let matched=0,unique=0
 for(const row of data.messages??[]){
    if(row.role!=='user')continue
    for(const part of Array.isArray(row.content)?row.content:[{text:row.content}]){
       const key=part.text?.match(/^CTX-task\d+/)?.[0]
       if(!key||part.text.length<500)continue
       assert(!part.text.includes('\ufffd'),'replacement during simulated user text transfer')
       const digest=createHash('sha256').update(part.text).digest('hex')
       if(corpus.has(key)){
         assert.equal(digest,corpus.get(key),key+' changed between two provider requests')
         matched++
       }else{corpus.set(key,digest);unique++}
    }
 }
 checks.push({chunks:parts.length,legacyMismatch:legacy!==raw,extraCharsPreviously:legacy.length-raw.length,matched,unique})
 fs.writeFileSync(process.env.TEST_ROOT+'/wire-utf8.json',JSON.stringify(checks))
 return raw
}
