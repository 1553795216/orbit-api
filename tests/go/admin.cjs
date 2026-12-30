const {chromium}=require('playwright')
const assert=require('node:assert/strict')
module.exports=async function adminUI(base,admin,customer){
 const browser=await chromium.launch({channel:'chrome',headless:true,args:['--enable-unsafe-swiftshader']})
 try{
  const p=await browser.newPage({viewport:{width:1350,height:960}})
  p.setDefaultTimeout(4000)
  const errors=[]
  p.on('pageerror',e=>{console.error(e.message);errors.push(e.message)})
  p.on('console',msg=>{if(msg.type()==='error'){console.error(msg.text());errors.push(msg.text())}})
  p.on('response',res=>{if(res.status()>=400)console.error(res.url(),res.status())})
  // The harness uses plain HTTP on loopback. Only attach the session to our own test server.
  let session=admin
  await p.route('**/*',route=>{
   if(new URL(route.request().url()).origin!==base)return route.abort()
   return route.fetch({headers:{...route.request().headers(),cookie:session,origin:base.replace('http:','https:')}}).then(response=>route.fulfill({response}))
  })
  await p.goto(base)
  await p.waitForSelector('#spline[data-status=ready] canvas',{timeout:20000})
  for(const width of [1920,390]){
   await p.setViewportSize({width,height:960})
   await p.locator('#heroCta').waitFor()
   assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),width)
  }
  await p.setViewportSize({width:1350,height:960})
  if(process.env.ORBIT_SHOTS){
   for(const [name,theme] of [['admin-home','light'],['admin-mobile','dark'],['console-home','light'],['console-dark','dark'],['console-mobile','dark']]){
    const isAdmin=name.startsWith('admin')
    session=isAdmin?admin:customer
    await p.setViewportSize(name.endsWith('mobile')?{width:390,height:844}:{width:1440,height:965})
    await p.evaluate(theme=>OrbitTheme.choose(theme),theme)
    await p.goto(base+(isAdmin?'/admin':'/console'))
    await p.waitForSelector('main h1')
    assert.equal(await p.locator('.rail .brand').textContent(),'良策API')
    await p.screenshot({path:process.env.ORBIT_SHOTS+'/'+name+'.png',animations:'disabled'})
   }
   session=admin
   await p.setViewportSize({width:1350,height:960})
  }
  await p.goto(base+'/admin#ops')
  const click=name=>p.getByRole('button',{name,exact:true}).first().click()
  const allowed='deepseek-v4.1-flash'
  await p.getByRole('link',{name:'客户分组',exact:true}).click()
  await click('新建分组')
  await p.locator('#group input[name=name]').fill('团队')
  await click('保存分组')
  await p.getByRole('cell',{name:'团队',exact:true}).waitFor()
  for(const name of ['客户分组','消费风控','客户管理']){
   await p.getByRole('link',{name,exact:true}).click()
   await p.waitForSelector('.records [data-a=pageNext]')
   assert.equal(await p.locator('.records tbody tr').count(),20)
   await click('下一页')
   await p.waitForSelector('.records [data-a=pageBack]')
   await p.fill('#search','ui-user-2345')
   assert.equal(await p.locator('.records tbody tr').count(),1)
   assert.match(await p.innerText('.records tbody'),/ui-user-2345/)
   assert.equal(await p.locator('.records [data-a=pageBack]').count(),0)
   await p.fill('#search','VIP')
   assert.match(await p.innerText('.records tbody'),/legacy/)
  }
  await click('发密钥')
  const keyForm=p.locator('#key')
  const keyModels=()=>keyForm.locator('[name=model] option:enabled').evaluateAll(options=>options.map(o=>o.value))
  assert.equal(await keyForm.locator('[name=rpm]').getAttribute('max'),'100')
  assert.deepEqual(await keyModels(),['',allowed])
  await keyForm.locator('[name=uid]').selectOption('3',{force:true})
  assert.equal(await keyForm.locator('[name=rpm]').getAttribute('max'),'60')
  assert.ok((await keyModels()).includes('hy4'))
  await keyForm.locator('[name=model]').selectOption('hy4',{force:true})
  await keyForm.locator('[name=uid]').selectOption('2',{force:true})
  assert.deepEqual(await keyModels(),['',allowed])
  assert.ok(await keyForm.locator('.primary').isDisabled(),'do not silently widen a single-model key when the customer changes')
  await keyForm.locator('[name=model]').selectOption(allowed,{force:true})
  assert.ok(await keyForm.locator('.primary').isEnabled())
  await p.click('[data-a=close]')
  await p.getByRole('link',{name:'渠道管理',exact:true}).click()
  await click('路由规则')
  await p.locator('#route input[name=weight]').fill('8')
  await click('保存路由')
  await p.getByText(/权重 8/).first().waitFor()
  session=customer
  await p.goto(base+'/console#groups')
  await p.waitForSelector('.credit-card')
  assert.equal(await p.locator('.plot path[d*="NaN"]').count(),0,'trend paths must have valid coordinates')
  assert.equal(await p.locator('nav [href="#groups"],nav [href="#ops"]').count(),0)
  assert.doesNotMatch(await p.innerText('body'),/采购|毛利|成本对账/)
  await p.click('nav [href="#profile"]')
  await p.waitForSelector('.settings')
  assert.match(await p.innerText('.settings'),/VIP/)
  await p.setViewportSize({width:390,height:844})
  await p.goto(base+'/console#history')
  await p.waitForSelector('#filters')
  assert.match(await p.locator('#filters [name=kid]').textContent(),/legacy/)
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth),390)
  assert.doesNotMatch(await p.innerText('body'),/成本核对|上游成本/)
  // The VIP group only permits one model. Its 70% price is based on the
  // administrator's [1, 2, 3] override, not the public reference catalog.
  await p.setViewportSize({width:1350,height:960})
  for(const path of ['/pricing','/pricing?model=hy4','/','/pricing?model='+allowed]){
   await p.goto(base+path)
   await p.waitForSelector('#choose',{state:'attached'})
   assert.equal(await p.inputValue('#choose'),allowed,path)
   assert.equal(await p.innerText('#estimate'),'¥1.365',path)
   assert.doesNotMatch(await p.innerText('body'),/5\s*折|五折/)
   assert.equal(await p.locator('#compare [role=status]').count(),path==='/pricing?model=hy4'?1:0)
  }
  assert.deepEqual(await p.locator('#choose option').evaluateAll(opts=>opts.map(o=>o.value)),[allowed])
  await p.fill('#v1','1000000')
  await p.click('[data-period=peak]')
  assert.equal(await p.innerText('#estimate'),'¥0.805')
  await p.goto(base+'/models')
  await p.waitForSelector('.offer')
  assert.doesNotMatch(await p.innerText('body'),/5\s*折|五折/)
  assert.match(await p.innerText('[data-model="'+allowed+'"]'),/¥2\.00/)
  assert.equal(await p.locator('a[href="/pricing?model=hy4"]').count(),0)
  // A group's last model can be removed from the deployment's rate file.
  await p.route(base+'/api/catalog',async route=>{
   const response=await route.fetch({headers:{...route.request().headers(),cookie:customer,origin:base.replace('http:','https:')}})
   await route.fulfill({response,json:{...await response.json(),personal:{}}})
  },{times:1})
  await p.goto(base+'/pricing')
  await p.waitForSelector('#compare')
  assert.match(await p.innerText('#compare'),/暂无可试算/)
  assert.equal(await p.locator('#estimate').count(),0)
  assert.deepEqual(errors,[])
  console.log('PASS Go admin and customer screens including pagination and search with 5000 extra customers')
 }finally{await browser.close()}
}
