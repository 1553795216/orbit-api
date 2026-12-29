const {chromium}=require('playwright'),assert=require('node:assert/strict')
module.exports=async(base,token,pass)=>{
 const browser=await chromium.launch({channel:'chrome',headless:true})
 try{
  const page=await browser.newPage()
  const errors=[]
  page.setDefaultTimeout(6000)
  page.on('pageerror',e=>errors.push(e.message))
  await page.goto(base)
  await page.waitForURL(base+'/setup')
  await page.waitForSelector('#setup button[type=submit]:enabled')
  const input=k=>page.locator('#setup [name="'+k+'"]')
  assert.equal(await input('name').inputValue(),'superadmin')
  assert.equal(await input('siteName').inputValue(),'Orbit API')
  assert.ok(await input('registration').isChecked())
  for(const width of [1440,390]){
   await page.setViewportSize({width,height:900})
   assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),width)
   if(process.env.ORBIT_SHOTS)await page.screenshot({path:process.env.ORBIT_SHOTS+'/setup-'+width+'.png',fullPage:true})
  }
  await input('token').fill(token)
  await input('siteName').fill('星云 AI')
  await input('pass').fill(pass)
  await input('confirm').fill(pass+'-typo')
  await page.click('#setup button[type=submit]')
  assert.match(await page.innerText('#notice'),/不一致/)
  await input('confirm').fill(pass)
  await page.click('#setup button[type=submit]')
  await page.waitForURL(/\/admin/).catch(async err=>{
    console.error('Setup failed:',await page.locator('#notice').textContent({timeout:500}).catch(()=>page.url()))
    throw err
  })
  await page.waitForSelector('.rail .brand',{state:'attached'})
  assert.equal(await page.locator('.rail .brand').textContent(),'星云 AI')
  await page.goto(base+'/setup')
  await page.waitForURL(base+'/login')
  await page.waitForSelector('#email-auth')
  assert.equal(await page.locator('header .wordmark strong').textContent(),'星云 AI')
  await page.goto(base+'/console#activate=placeholder')
  assert.equal(await page.locator('.auth .brand-name').textContent(),'星云 AI')
  assert.deepEqual(errors,[])
  console.log('PASS first install UI, mobile, automatic sign-in and setup closure')
 }finally{await browser.close()}
}
