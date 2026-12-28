import assert from 'node:assert/strict'
export async function probe({browser,origin,cookie,local,record,root,rpc,mode}){
 const page=await browser.newPage({locale:'zh-CN',viewport:{width:1500,height:920},reducedMotion:'reduce',serviceWorkers:'block'})
 page.setDefaultTimeout(16000)
 await page.context().addCookies(cookie.split('; ').map(c=>({name:c.slice(0,c.indexOf('=')),value:c.slice(c.indexOf('=')+1),url:origin})))
 await page.route('**/*',r=>new URL(r.request().url()).origin===origin?r.continue():r.abort())
 const errors=[]
 page.on('pageerror',e=>errors.push(e.name))
 const pause=(n=500)=>page.waitForTimeout(n), button=name=>page.getByRole('button',{name,exact:true}).first()
 const esc=async()=>{await page.keyboard.press('Escape');await pause(380)}
 const snap=name=>['content','memory-open','rates','diagnostic'].includes(name) && page.screenshot({path:root+'/'+name+'.png',timeout:20000})
 try{
 assert.equal((await page.goto(origin,{timeout:90000})).status(),200)
 await page.waitForLoadState('networkidle',{timeout:16000});await pause(4500)
 if(await button('继续').isVisible())await button('继续').click()
 await esc()
 if(await button('添加 API Key').isVisible()){await button('添加 API Key').click();await button('稍后配置').click();await pause(700)}
 await esc();await pause()
const settings=async()=>{await button('账号菜单').click()
 await page.getByText('设置',{exact:true}).first().click()
 await page.getByText('上下文管理',{exact:true}).first().click()
 await page.locator('.cm-settings-form').waitFor()
 await pause()}
const view=async(width,colorScheme)=>{
  await page.emulateMedia({colorScheme})
  await page.setViewportSize({width,height:940})
  // DSH applies system appearance asynchronously. Check the host, not just Chromium.
  await page.waitForFunction(({width,dark})=>innerWidth===width &&
    matchMedia('(prefers-color-scheme: dark)').matches===dark &&
    document.body.hasAttribute('data-ds-dark-theme')===dark,
    {width,dark:colorScheme==='dark'},{timeout:6000})
  await pause(330)
}
const rows=[], palettes=[]
async function checkPalette(){
 const result=await page.locator(inspectRoot).evaluate(el=>{
   const card=el.querySelector('.cmv-composition')
   const ctx=document.createElement('canvas').getContext('2d',{willReadFrequently:true})
   function color(s){ctx.clearRect(0,0,1,1);ctx.fillStyle=s;ctx.fillRect(0,0,1,1);return Array.from(ctx.getImageData(0,0,1,1).data)}
   function luminance(rgb){return rgb.slice(0,3).map(x=>x/255).reduce((a,x,i)=>a+[.2126,.7152,.0722][i]*(x<.04045?x/12.92:Math.pow((x+.055)/1.055,2.4)),0)}
   function ratio(x,y){const a=luminance(x),b=luminance(y);return +((Math.max(a,b)+.05)/(Math.min(a,b)+.05)).toFixed(2)}
   const get=node=>getComputedStyle(node)
   const track=color(get(card.querySelector('.cmv-category-track')).backgroundColor)
   const base=color(get(card).getPropertyValue('--dsw-alias-bg-layer-1'))
   const bg=base.map((v,i)=>v+(track[i]-v)*track[3]/255)
   const label=get(card.querySelector('.cmv-capacity-stack button .cmv-segment-label')).color
   return ['summary','message','instruction','tool','other'].map(key=>{
     const c=color(get(card).getPropertyValue('--cmv-composition-'+key))
     const part=card.querySelector('.cmv-capacity-stack button[data-color="'+key+'"]')
     return {key,fg:ratio(c,color(label)),bar:ratio(c,bg),match:!part||String(c)===String(color(get(part).backgroundColor))}
   })
 })
 palettes.push(result); record('contrast.json',palettes);console.log('palette',result.map(p=>p.fg+'/'+p.bar).join(','))
 assert(result.every(p=>p.fg>4.5&&p.bar>3&&p.match))
}

const themes=[[800,'light'],[560,'light'],[560,'dark'],[800,'dark']]
const audit=async(root,name,screen=false)=>{
  const m=await page.locator(root).first().evaluate((e)=>{
   const all=s=>[...e.querySelectorAll(s)]
   const visible=i=>!!i.getClientRects().length&&getComputedStyle(i).visibility!=='hidden'
   const exists=all('*').filter(visible)
   const id=i=>i.tagName+'.'+String(i.className).slice(0,40)
   const box=i=>i.getBoundingClientRect()
   const inner=e.querySelector('.cmv-inner')||e
   const left=box(inner).x+parseFloat(getComputedStyle(inner).paddingLeft)+(parseFloat(getComputedStyle(inner).borderLeftWidth)||0)
   const issues={}
   function check(k,els){if(els.length)issues[k]=[...new Set(els.map(id))].slice(0,12)}
   check('dropdown', all('select,details,[aria-haspopup=menu],[role=combobox],[aria-haspopup=listbox],[role=listbox],[role=menu],input[type=number]'))
   check('nestedScroll',exists.filter(i=>/^(auto|scroll)$/.test(getComputedStyle(i).overflowY)&&i.scrollHeight>i.clientHeight+1))
   check('leftDrift',all('.cm-title,.cm-subpage>h2,.cm-facts,.cm-readout,.cm-group>h3,.cm-group-body,.cm-native-save,.cm-back,.cmv-stats,.cmv-composition,.cmv-hero,.cmv-content-tools,.cm-categories').filter(i=>visible(i)&&Math.abs(box(i).x-left)>.7))
   check('KPIclip',all('.cmv-stat-value,.cmv-stat-head h3,.cmv-number,.cm-step input,.cm-segments button').filter(i=>visible(i)&&(i.scrollWidth>i.clientWidth+1||i.scrollHeight>i.clientHeight+1)))
   check('wrongHeight',all('.cm-segments,.cm-step,.cm-chips:not(.cm-categories),.cm-categories button,.cm-back,.cmv-tabs,.cmv-usage-mode').filter(i=>visible(i)&&Math.abs(box(i).height-32)>.5))
   check('centering',all('.cm-step').filter(visible).filter(i=>{const l=box(i.querySelector('input')),r=box(i.querySelector('small')),c=box(i); return Math.abs((l.x+r.right-c.x-c.right)/2)>1}))
   check('overflows',exists.filter(i=>i.clientWidth>0&&box(i).width>0&&(box(i).right>box(e).right+2||box(i).x<box(e).x-2)&&!i.closest('svg')))
   if(e.scrollWidth>e.clientWidth+1)issues.horizontalOverflow=e.scrollWidth-e.clientWidth
   const controls=all('.cm-segments,.cm-chips:not(.cm-categories),.cmv-tabs,.cmv-usage-mode').filter(visible)
   const radius=i=>parseFloat(getComputedStyle(i).borderTopLeftRadius)
   const bad=(e,r,h)=>radius(e)!==r||h&&Math.abs(box(e).height-h)>.2
   check('pill',controls.filter(i=>bad(i,16,32)||getComputedStyle(i).paddingTop!=='4px'||[...i.children].some(n=>bad(n,12,24))))
   const groups=all('.cm-group-body').filter(visible)
   check('groups',groups.filter(i=>bad(i,16)||getComputedStyle(i).paddingLeft!=='4px'||[...i.querySelectorAll(':scope>.cm-row,:scope>.cm-drill')].some(n=>radius(n)!==12)))
   const steps=all('.cm-step').filter(visible)
   check('steps',steps.filter(i=>bad(i,8,32)||[...i.querySelectorAll('button')].some(n=>bad(n,4,24)||box(n).width!==24)))
   const switches=all('[role=switch]').filter(visible)
   check('switches',switches.filter(i=>bad(i,12,24)||box(i).width!==40))
   const arrows=all('.cm-drill>i').filter(visible)
   check('arrow',arrows.filter(i=>box(i).height!==16||Math.abs(box(i).y-box(i.parentNode.querySelector('.cm-drill-title')).y-4)>.4))
   const roundNodes=all('.cm-segments,.cm-segments>button,.cm-chips,.cm-chips>button,.cmv-tabs,.cmv-tabs>button,.cmv-usage-mode,.cmv-usage-mode>button,[role=switch],[role=switch]>span,.cm-readiness,.cmv-binding-status,.cmv-chip,.cmv-donut,.cmv-donut>span,.cmv-meter,.cmv-request-track,.cmv-team-member-sharebar,.cmv-category-track,.cmv-trend-event>i').filter(visible)
   const arcs=roundNodes.flatMap(n=>{
     const parts=[]
     for(const pseudo of [null,'::before','::after']){
       const style=getComputedStyle(n,pseudo)
       if(pseudo&&['none','normal'].includes(style.content)) continue
       if(!parseFloat(style.borderTopLeftRadius)) continue
       parts.push({node:id(n)+(pseudo??''),curve:style.cornerShape,r:style.borderTopLeftRadius})
     }
     return parts
   })
   const reference=document.createElement('span')
   reference.style.cornerShape='round'
   e.appendChild(reference)
   const round=getComputedStyle(reference).cornerShape
   reference.remove()
   if(!['round','superellipse(1)'].includes(round)||arcs.some(x=>x.curve!==round))issues.cornerShape={round,arcs:arcs.filter(x=>x.curve!==round)}

   check('thumb',switches.filter(i=>{const n=i.firstElementChild;return !n||bad(n,8,16)||box(n).width!==16}))
   const metrics={round,arcs,arrows:arrows.map(i=>[box(i).height,box(i).y-box(i.parentNode.querySelector('.cm-drill-title')).y]),steps:steps.map(i=>[box(i).width,box(i).height,box(i.querySelector('button')).width]),thumbs:switches.map(i=>[box(i).width,box(i).height,box(i.firstElementChild).width])}
   const kpi=all('.cmv-stat-value').filter(visible)
   const counts={controls:controls.length,steps:steps.length,switches:switches.length,groups:groups.length,arrows:arrows.length,kpi:kpi.length}
   const geometry=controls.map(n=>[n.className,box(n).width,box(n).height,radius(n),radius(n.firstElementChild),getComputedStyle(n.querySelector('[aria-checked=true],[aria-pressed=true]')??n).borderColor])
   return {metrics,counts,geometry,switchShape:switches[0]?.outerHTML.slice(0,350),width:innerWidth,theme:document.body.hasAttribute('data-ds-dark-theme')?'dark':'light',contentWidth:e.clientWidth,issues}
  })
  rows.push({...m,name}); record('geometry.json',{rows,errors});console.log(name,m.width,m.theme,m.contentWidth);if(Object.keys(m.issues).length)console.log(name,m.width,m.theme,m.issues)
  if(screen)await snap(name+'-'+m.width+'-'+m.theme)
}
const loop=async(root,name,screen=false)=>{for(let [w,t] of themes){await view(w,t);await audit(root,name,screen);assert.equal(rows.at(-1).theme,t)}}
const go=async selector=>{let el=page.locator(selector).first();await el.click();await pause(300)}
const via=async selector=>{const id=await page.locator(selector).first().getAttribute('id');await go('[aria-controls="'+id+'"]')}
const settingsRoot='.cm-settings-form'
const inspectRoot='.cmv-view'
const checked=async selector=>await page.locator(selector).first().isVisible()

 const input=page.locator('[contenteditable=true]:visible').first()
 await input.waitFor()
 if(mode==='clock'){
   const pill=page.locator('.cmi-peak').first()
   await pill.waitFor()
   const closeWelcome=async()=>{
     const heading=page.getByText('开始使用',{exact:true}).first()
     if(await heading.isVisible()){
        await button('关闭').click()
        await heading.waitFor({state:'hidden'})
     }
   }
   await pause(950);await closeWelcome()
   const boundary=[]
   for(const [time,period] of [['08:59','offpeak'],['09:00','peak'],['11:59','peak'],['12:00','offpeak'],['13:59','offpeak'],['14:00','peak'],['17:59','peak'],['18:00','offpeak']]){
     await page.clock.setFixedTime(new Date('2026-12-15T'+time+':00+08:00'))
     await page.evaluate(()=>window.dispatchEvent(new Event('focus')))
     await pause(220)
     const visible=await pill.getAttribute('data-period')
     const text=await pill.locator('button').first().getAttribute('aria-label')
     assert.equal(visible,period,time)
     assert(text.includes(period==='peak'?'高峰期':'低谷期'))
     boundary.push({time,period:visible,label:text})
     if(time==='09:00'||time==='12:00')await snap(visible)
   }
   await closeWelcome()
   await pill.locator('button').first().click()
   await loop('.cmi-price-panel','billing',true)
   await button('模型单价').click();await page.locator('.cmi-price-table').waitFor()
   assert.equal(await page.locator('.cmi-price-table td').count(),6)
   await snap('rates')
   await loop('.cmi-price-panel','price',true)
   await esc()
   assert(await button('模型单价').isVisible())
   await esc()
   assert(!await page.locator('.cmi-price-panel').isVisible())
   assert(rows.every(r=>!Object.keys(r.issues).length))
   assert.equal(local.requests.length,0)
   assert.deepEqual(errors,[])
   record('periods.json',boundary)
   console.log('periods',boundary.map(r=>r.period),'price table passed')
   return
 }
 await page.getByText('本机测试',{exact:true}).first().waitFor()
 if(!process.env.HUB_TEST)assert.equal(await page.locator('.cmi-peak:visible').count(),0)
 const wait=async(fn,label,limit=40000)=>{
  const end=Date.now()+limit
  while(Date.now()<end){if(await fn())return; await pause(180)}
  throw Error('timeout '+label)
 }
 const send=async(text)=>{
   await input.fill(text)
   await button('发送消息').click()
 }
 await send('CTX-task0 验证合成会话。')
 await wait(()=>local.requests.length>0,'first reply')
 await page.getByText('合成回复 0',{exact:true}).first().waitFor()
 await pause(1200)
 const sessions=(await rpc('session/list',{_request:{}})).items
 const target=sessions.find(s=>!s.blank)
 assert(target)
 const sessionId=target.sessionId
 const inspect=async()=>rpc('contextInspector/inspect',{query:{sessionId,atSeq:null,offset:0,category:'all',search:'',sort:'size',archived:false}})
 const read=async()=>rpc('contextInspector/sessionUsage',{query:{sessionId}})
 const before=await inspect()
 console.log('first',before.pressure,before.model,before.total,local.requests.length)
 assert.equal(before.model.provider,process.env.HUB_TEST?process.env.CASE_PROVIDER:'test-local')
 assert(before.pressure.input>0||before.pressure.projected>0)
 assert.equal(before.pressure.window,64000)
 const usage=await read()
 console.log('usage',usage.status,usage.requestTokens,usage.settledAttempts)
 assert.equal(usage.status,'ready')
 assert(usage.requestTokens>0)
 if(process.env.HUB_TEST){
   assert.equal(usage.settledAttempts,1)
   assert.equal(before.model.model,process.env.HUB_TEST)
   const r=before.efficiency.requests.at(-1)
   assert.equal(r.provider,process.env.CASE_PROVIDER)
   assert.equal(usage.total,null)
   assert.equal(usage.peak,null)
   assert.equal(usage.offpeak,null)
   assert(!('fixed' in usage)&&!('tokenHub' in usage))
   assert.equal(await page.locator('.cmi-peak').count(),0)
   await page.getByText('上下文',{exact:true}).first().click()
   await page.locator('.cmv-composition-line').first().waitFor()
   const footer=page.locator('.cmv-usage-footer').first()
   await footer.scrollIntoViewIfNeeded()
   await pause(750)
   assert(!/¥|腾讯云|参考价/.test(await footer.innerText()))
   await snap('no-fee');assert.deepEqual(errors,[])
   record('fee.json',{usage,model:before.model,provider:r.provider,indicator:false});console.log('excluded',r.provider,r.model)
   return
 }
 const seat=page.locator('[data-composer-seat]').first()
 await seat.waitFor()
 await snap('composer')
 const tab=async name=>{await page.getByText(name,{exact:true}).first().click();await pause(800)}
 await input.fill('本机保存未发送草稿')
 await tab('上下文')
 await page.locator('.cmv-composition-line').first().waitFor()
 assert(!await seat.isVisible())
 await button('展开当前有效内容').click()
 await page.locator('#cmi-content-panel .cmi-content-list').waitFor()
 await snap('content')
 await esc()
 await tab('对话')
 assert((await input.innerText()).includes('未发送草稿'))
 local.arm()
 let task
 for(let i=1;i<=6;i++){
   task='CTX-task'+i
   // Cross the pre-request gate in one step before Basic can compact between turns.
   const body=Array.from({length:i===4?365:185},(_,n)=>'第'+i+'轮记录 '+n+'。Test local context manager, keep '+(n+301)+' items, no external action.').join('\n')
   const prev=local.requests.length
   await send(task+' 合成进度记录。\n'+body)
   await wait(()=>local.requests.length>prev,'next request')
   if(local.holding) break
   await button('发送消息').waitFor()
   await pause(900)
 }
 assert(local.holding,'expected pressure summary')
 const n=local.requests.length
 assert(local.requests.at(-1).summary)
 const queued=['CTX-queue1 合成同文','CTX-withdraw1 撤回','CTX-queue1 合成同文','CTX-queue2 最后']
 const remove=seat.getByRole('button',{name:'删除排队消息'})
 for (const [i,msg] of queued.entries()){
   await input.fill(msg)
   await pause(250)
   await input.press('Enter')
   await pause(600)
   if(i&&!(await remove.count()))await seat.getByText((i+1)+' 条排队消息',{exact:true}).first().click()
   await wait(async()=>await remove.count()===i+1,'enqueue '+i,6000)
 }
 await remove.nth(1).click()
 await wait(async()=>await remove.count()===3,'withdraw',6000)
 await tab('上下文')
 await tab('对话')
 await pause(650)
 await snap('after-tab')
 assert.equal(local.requests.length,n)
 await snap('queued')
 local.release()
 await wait(()=>local.requests.length>=n+4,'followups after summary')
 await wait(async()=>!(await rpc('session/list',{_request:{}})).items.find(s=>s.sessionId===sessionId).running,'idle')
 await pause(1300)
 const resumed=local.requests.slice(n)
 console.log('resumed',resumed.map(r=>r.markers))
 assert.deepEqual(resumed.map(r=>r.summary),[false,false,false,false])
 assert.deepEqual(resumed.map(r=>r.markers.filter(m=>m.startsWith('CTX-queue'))),[[],['CTX-queue1'],['CTX-queue1','CTX-queue1'],['CTX-queue1','CTX-queue1','CTX-queue2']])
 assert(!resumed.some(r=>r.markers.includes('CTX-withdraw1')))
 await page.reload()
 await pause(4800)
 assert.equal(local.requests.length,n+4)
 assert.equal(resumed[0].markers.filter(m=>m===task).length,1)
 assert.equal(local.requests.filter(r=>r.summary).length,1)
 assert.equal(await seat.getByRole('button',{name:'删除排队消息'}).count(),0)
 const after=await inspect(), billed=await read()
 assert(after.activeCount>0&&after.parts.length>0)
 assert.equal(billed.summary.attempts,1)
 assert(billed.summary.tokens>0)
 assert.equal(billed.retries,0)
 await tab('上下文')
 await page.locator('.cmv-records .cm-event').first().waitFor()
 const timeline=await page.locator('.cmv-records').innerText()
 assert(timeline.includes('已完成')&&timeline.includes('请求前'))
 await snap('inspector')
 const cards=page.locator('.cmv-memory-block:visible')
 await cards.first().waitFor()
 const first=after.compactions.findLast(r=>r.applied && r.kind==='compact' && r.checkpoint)
 assert(first?.checkpoint)
 const blockStats=[]
 const meter=page.locator('.cmv-trend-comparison').first()
 const requestsBefore=local.requests.length
 const viaTrend=page.locator('.cmv-trend-actions button').filter({hasText:'查看记忆'})
 assert((await viaTrend.innerText()).includes('#'+first.checkpoint.seq))
 await viaTrend.click()
 await page.locator('.cmv-checkpoint-reader:visible .cmv-checkpoint-fields').waitFor()
 await esc()
 assert(await viaTrend.evaluate(e=>e===document.activeElement))
 for(const [width,theme] of [[1150,'light'],[800,'light'],[560,'light'],[560,'dark'],[800,'dark'],[1150,'dark']]){
   await view(width,theme)
   await meter.evaluate(e=>e.scrollIntoView({block:'start',behavior:'instant'}))
   await pause(300)
   const geom=await page.evaluate(()=>{
     const bounds=e=>e.getBoundingClientRect().toJSON()
     const bg=e=>getComputedStyle(e).backgroundColor
     const bar=Array.from(document.querySelectorAll('.cmv-trend-bar')).map(b=>({stage:b.dataset.stage,fill:bg(b),outline:getComputedStyle(b).outlineStyle,box:bounds(b),legend:bg(document.querySelector('.cmv-trend-legend [data-kind="'+b.dataset.stage+'"] i'))}))
     const clip=[...document.querySelectorAll('.cmv-memory-block,.cmv-memory-block span,.cmv-memory-size')].some(el=>el.scrollWidth>el.clientWidth+1)
     const block=Array.from(document.querySelectorAll('.cmv-memory-block')).map(b=>({seq:b.dataset.checkpoint,box:bounds(b),label:b.getAttribute('aria-label')}))
     const compare=[...document.querySelectorAll('.cmv-compactions .cmv-compare i')].map(bg);return {bar,block,clip,compare}
   })
   blockStats.push({width,theme,geom});record('memory-blocks.json',blockStats)
   assert.equal(geom.block[0].seq,String(first.checkpoint.seq))
   assert.equal(geom.clip,false);assert.deepEqual(geom.compare,geom.bar.slice(-2).map(it=>it.fill))
   assert(geom.bar.length>=2&&geom.bar.every(b=>!['transparent','rgba(0, 0, 0, 0)'].includes(b.fill)&&b.outline==='none'&&b.box.height>0&&b.legend===b.fill))
   assert.notEqual(geom.bar[0].fill,geom.bar[1].fill)
   await page.locator('.cmv-trend').first().evaluate(e=>e.scrollIntoView({block:'center',behavior:'instant'}))
   await pause(120)
 }
 await view(800,'light')
 await cards.first().focus()
 await page.keyboard.press('Enter')
 const reader=page.locator('.cmv-checkpoint-reader:visible')
 await reader.locator('.cmv-checkpoint-fields').waitFor()
 assert.equal(await reader.locator('.cmv-checkpoint-fields > section').count(),7)
 assert((await reader.innerText()).includes('核对上下文'))
 assert((await reader.innerText()).includes('验证队列'))
 assert((await reader.innerText()).includes('检查工具栏'))
 assert((await reader.innerText()).includes('CTX-task0'))
 await snap('memory-open')
 await esc()
 assert(await cards.first().evaluate(el=>document.activeElement===el))
 await cards.first().click()
 await reader.locator('.cmv-summary-source .cmi-content-list button').first().waitFor()
 await esc()
 assert.equal(local.requests.length,requestsBefore)
 record('memory-verified.json',{checkpoint:first.checkpoint.seq,layouts:blockStats.length,fields:7,matchedSource:true,keyboard:true,restoredFocus:true,extraRequests:0})
 await view(1450,'light')

await loop(inspectRoot,'overview',true)
await view(800,'dark'); await checkPalette();await view(800,'light');await checkPalette()
const summaryTabs=page.locator('.cmv-tabs:visible button')
assert.equal(await summaryTabs.count(),3)
for (let i of [1,2,0]) {
  await summaryTabs.nth(i).click(); await pause(400)
  assert.equal(await summaryTabs.nth(i).getAttribute('aria-pressed'),'true')
}
await summaryTabs.first().scrollIntoViewIfNeeded()
await loop(inspectRoot,'summary-tabs',true)
await button('展开当前有效内容').click()
await page.locator('#cmi-content-panel .cmi-content-list').waitFor()
await loop(inspectRoot,'contents',true)
await go('#cmi-content-panel .cm-chips button:nth-child(2)')
const search=page.locator('.cmv-content-tools input')
await search.fill('测');await pause(475)
assert(await search.evaluate(e=>e===document.activeElement))
await search.fill('');await pause(480)
await esc()
assert(await button('展开当前有效内容').isVisible())
await via('.cmv-more');await via('.cmv-run-details')
await loop(inspectRoot,'runtime',true)
await esc();await esc()
await go('.cmv-records .cm-event')
await loop(inspectRoot,'record',true)

 await button('查看摘要').click()
 await page.getByText('核对上下文',{exact:true}).filter({visible:true}).first().waitFor()
 await page.getByText('来源原文',{exact:true}).filter({visible:true}).first().waitFor()
 assert((await page.locator('body').innerText()).includes('CTX-task0'))
 await snap('checkpoint')
 await loop(inspectRoot,'checkpoint',true)
 await esc();await esc();await view(1450,'light')
 await tab('对话')
 assert(await checked('[data-composer-seat]'))
 await settings()
 await button('恢复推荐值').click()
 await page.locator('.cm-title').first().scrollIntoViewIfNeeded()
 await view(390,'light');await audit(settingsRoot,'narrow',true)
 await loop(settingsRoot,'settings',true)
const idle=page.locator('#context-manager-idleMinutes')
const waitRow=page.locator('.cm-native-value:has(#context-manager-idleMinutes)')
for (const [w,scheme] of themes){
  await view(w,scheme)
  const before=await waitRow.boundingBox()
  await waitRow.locator('.cm-step button').last().click()
  assert.equal(await idle.inputValue(),'16')
  assert.equal(await waitRow.locator('.cm-reset').count(),0)
  assert.equal((await waitRow.boundingBox()).height,before.height)
  assert(await waitRow.locator('.cm-step').isVisible())
  await page.locator('.cm-presets [aria-label="15 分钟"]').click()
  assert.equal(await idle.inputValue(),'15')
  console.log('wait PASS',w,scheme,before.height)
}
await view(800,'dark')
const radios=page.locator('#context-manager-triggerPercent [role=radio]')
await radios.nth(1).focus()
await page.keyboard.press('ArrowRight')
assert.equal(await radios.nth(2).getAttribute('aria-checked'),'true')
assert.equal(await page.locator('#context-manager-customTrigger').count(),0)
await page.keyboard.press('ArrowRight')
assert.equal(await radios.nth(3).getAttribute('aria-checked'),'true')
assert(await page.locator('#context-manager-customTrigger').isVisible())
await page.getByRole('radio',{name:'限制压缩后占用',exact:true}).click()
await page.locator('#context-manager-customTrigger').fill('84')
await loop(settingsRoot,'custom',true)
assert((await page.locator('.cm-preview').innerText()).includes('84%'))
await go('.cm-native-advanced')
await loop(settingsRoot,'advanced',true)
const modeChoice=page.locator('#context-manager-summaryTimeoutMode [role=radio]')
await modeChoice.first().click()
assert.equal(await page.locator('#context-manager-summaryTotalMs').count(),0)
assert(await page.locator('#context-manager-timeoutMs').isEnabled())
await modeChoice.last().click()
assert(await page.locator('#context-manager-summaryTotalMs').isVisible())
assert(await page.locator('#context-manager-timeoutMs').isDisabled())
await loop(settingsRoot,'timeouts',true)
for(const [w,scheme] of themes){
  await view(w,scheme)
  for(const id of ['summaryTotalMs','summaryFirstOutputMs','summaryStallMs','archiveSearchLimit','recentPercent']){
    assert(await page.locator('.cm-step:has(#context-manager-'+id+')').isVisible())
  }
}

await esc()
assert(await page.locator('.cm-native-advanced').evaluate(e=>document.activeElement===e))
assert.equal(await page.locator('#context-manager-customTrigger').inputValue(),'84')
await button('技术详情').click()
await loop(settingsRoot,'technical',true)
await esc()
assert(await button('技术详情').evaluate(e=>document.activeElement===e))
await button('取消修改').click()
assert.equal(await page.locator('#context-manager-customTrigger').inputValue(),'50')
await button('恢复推荐值').click()
assert.equal(await page.locator('#context-manager-customTrigger').count(),0)
assert.equal(await page.getByRole('radio',{name:'80%',exact:true}).getAttribute('aria-checked'),'true')
await page.getByRole('radio',{name:'85%',exact:true}).click()
await page.locator('.cm-presets [aria-label="30 分钟"]').click()
await button('保存设置').click()
await page.getByText('设置已保存。',{exact:true}).waitFor()
await esc();await view(1450,'light')
await page.reload({timeout:30000});await pause(4600)
if(await button('继续').isVisible())await button('继续').click()
await esc()
if(await button('添加 API Key').isVisible()){await button('添加 API Key').click();await button('稍后配置').click();await pause(550)}
await settings()
assert.equal(await page.getByRole('radio',{name:'85%',exact:true}).getAttribute('aria-checked'),'true')
assert.equal(await idle.inputValue(),'30')
assert.equal(await waitRow.locator('.cm-reset').count(),0)
await button('恢复推荐值').click()
await button('保存设置').click()
await page.getByText('设置已保存。',{exact:true}).waitFor()
assert.equal(await page.getByRole('radio',{name:'80%',exact:true}).getAttribute('aria-checked'),'true')
assert.equal(await page.locator('#context-manager-idleMinutes').inputValue(),'15')
console.log('done',rows.length,'save, reload, restore and save verified')

 record('interactions.json',{readback:true,timeStep:'15→16→15',draft84:true,save85and30:true,restored80and15:true,escFocus:true,summaryTabs:3,radioKeyboard:true,timeModes:true})
 assert(rows.every(r=>!Object.keys(r.issues).length))
 assert.deepEqual(errors,[])
 record('checks.json',{draftRetained:true,input:true,historyPanel:true,pressure:after.pressure,activeCount:after.activeCount,parts:after.parts,model:after.model,beforeRequest:usage.requestTokens,afterRequest:billed.requestTokens,summary:billed.summary,queueInOrder:true,providerRetries:billed.retries,timeline,openedSummary:true})
 console.log('full UI passed',billed.requestTokens,billed.summary.tokens)

 }catch(e){await snap('diagnostic').catch(()=>{});throw e}
 finally{local.release();record('page-errors.json',errors)}
}
