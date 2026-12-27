import {readRequest} from './wire-body.mjs'
import http from 'node:http'
import fs from 'node:fs'
export const requests=[]
export let holding=false
export let release=()=>{}
let hold=false
export function arm(){hold=true}
export const mock=http.createServer(async(req,res)=>{
 if(req.method==='GET'){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({object:'list',data:[{id:'context-test',object:'model'}]}));return}
 const raw=await readRequest(req)
 const b=JSON.parse(raw)
 const summary=raw.includes('uncertainties')&&raw.includes('constraints')&&raw.includes('completed')
 const markers=(b.messages??[]).filter(m=>m.role==='user').flatMap(m=>JSON.stringify(m.content).match(/CTX-(?:task|queue|withdraw)\d+/g)??[])
 const reply=summary?JSON.stringify({goal:'核对上下文',constraints:['本机隔离'],completed:['准备合成记录'],pending:['验证队列'],evidence:['测试样本'],next:'检查工具栏',uncertainties:[]}):'合成回复 '+requests.length
 const usage={prompt_tokens:Math.ceil(raw.length/3),completion_tokens:12,total_tokens:Math.ceil(raw.length/3)+12}
 const base={id:'chatcmpl-local-'+requests.length,created:Math.floor(Date.now()/1000),model:b.model}
 requests.push({summary,markers,model:b.model,usage})
 fs.writeFileSync(process.env.TEST_ROOT+'/requests.json',JSON.stringify(requests,null,2))
 if(summary&&hold){
   hold=false; holding=true
   await new Promise(r=>{const timer=setTimeout(r,65000);release=()=>{clearTimeout(timer);r()};res.on('close',release)})
   holding=false
   if(res.destroyed)return
 }
 const message={role:'assistant',content:reply}
 if(!b.stream){res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({...base,object:'chat.completion',choices:[{index:0,message,finish_reason:'stop'}],usage}));return}
 res.writeHead(200,{'Content-Type':'text/event-stream','Cache-Control':'no-cache'})
 for(const chunk of [{choices:[{index:0,delta:message,finish_reason:null}]},{choices:[{index:0,delta:{},finish_reason:'stop'}],usage}])res.write('data: '+JSON.stringify({...base,object:'chat.completion.chunk',...chunk})+'\n\n')
 res.end('data: [DONE]\n\n')
})
await new Promise(r=>mock.listen(0,'127.0.0.1',r))
export const patch=`
- id: ui-settings-general
  name: "@deepseek-ai/dsh-client-ui-settings-general"
  config:
    welcomeNoticeVersion: 2026-09-28.1
- id: llm-pi-ai
  name: "@deepseek-ai/dsh-llm-pi-ai"
  config:
    providers:
      test-local:
        displayName: 本机模拟
        apiKeyEnv: LOCAL_MOCK_ONLY
        api: openai-completions
        baseURL: http://127.0.0.1:${mock.address().port}/v1
        models:
          - id: context-test
            name: 本机测试
            contextWindow: 64000
            maxTokens: 4096
- id: agent-default-model
  name: "@deepseek-ai/dsh-agent-default-model"
  config:
    provider: test-local
    model: context-test
- id: context-manager
  name: "@missher/dsh-context-manager"
  config:
    policy:
      triggerPercent: 50
      idleEnabled: false
`
