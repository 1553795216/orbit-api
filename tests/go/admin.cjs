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
  await p.goto(base+'/admin#ops')
  const click=name=>p.getByRole('button',{name,exact:true}).first().click()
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
  assert.deepEqual(errors,[])
  console.log('PASS Go admin and customer screens including pagination and search with 5000 extra customers')
 }finally{await browser.close()}
}
