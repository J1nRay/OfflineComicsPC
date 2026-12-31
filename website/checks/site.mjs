import assert from 'node:assert/strict'
import {mkdirSync,readFileSync,existsSync} from 'node:fs'
import {resolve} from 'node:path'
import {pathToFileURL,fileURLToPath} from 'node:url'
import {chromium} from 'playwright-core'

const out='checks/output/'
mkdirSync(out,{recursive:true})
const browser=await chromium.launch({channel:'chrome'})
const page=await browser.newPage({reducedMotion:'reduce'})
page.setDefaultTimeout(5000)
const errors=[]
page.on('pageerror',err=>errors.push(err.message))
page.on('requestfailed',req=>{
  const reason=req.failure()?.errorText
  if(reason!=='net::ERR_ABORTED')errors.push(reason+' '+req.url().slice(0,100))
})
const open=file=>page.goto(pathToFileURL(resolve('dist',file)).href)
const shot=name=>page.screenshot({path:out+name+'.png'})
async function checkLayout(){
  await page.waitForLoadState('load')
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth &&
    [...document.images].every(img=>img.naturalWidth>0)))
  for(const url of await page.locator('a[href]').evaluateAll(links=>links.map(a=>a.href))){
    if(url.startsWith('file:'))assert(existsSync(fileURLToPath(url)),url)
  }
}
async function switchTo(from,link,to){
  const state='#user-content-panel-'
  await page.locator(state+from+' a').nth(link).click()
  assert(page.url().endsWith(state+to))
  const edge=await page.locator(state+to).evaluate(el=>{
    const box=el.closest('pre').getBoundingClientRect(),target=el.getBoundingClientRect()
    return Math.max(Math.abs(target.left-box.left),Math.abs(target.right-box.right))
  })
  assert(edge<60,'Incorrect README scroll position: '+edge)
}
try{
  for(const [width,height] of [[1440,900],[390,844],[820,1100],[320,680]]){
    await page.setViewportSize({width,height})
    await open('index.html')
    await checkLayout()
    assert.equal(await page.locator('section').count(),4)
    assert.equal(await page.locator('nav a[href="readme.html"]').count(),1)
    assert(await page.locator('.bar').evaluate(el=>el.offsetHeight<=80 && [...el.querySelectorAll('a')].every(a=>a.getClientRects().length<=1)))
    await shot('home-'+width)
    await page.click('nav a[href="readme.html"]')
    await checkLayout()
    assert.equal(await page.locator('article h2').count(),readFileSync('../README.md','utf8').match(/^## /gm).length)
    assert(await page.evaluate(()=>[...document.querySelectorAll('a[href^="#"]')].every(a=>document.getElementById(decodeURIComponent(a.hash.slice(1))))))
    await shot('doc-'+width)
    if(width!==1440 && width!==390)continue
    await page.click('details:first-of-type summary')
    await page.click('a[href="index.html#scene-3"]')
    await page.waitForLoadState('load')
    await page.locator('#scene-3').waitFor()
    await page.waitForFunction(()=>{const box=document.querySelector('#scene-3').getBoundingClientRect();return box.top<innerHeight && box.bottom>0})
    await shot('chapter-'+width)
    await open('readme.html')
    await switchTo(0,0,1)
    await switchTo(1,0,2)
    await switchTo(2,0,3)
    await page.click('#user-content-panel-3 a')
    await page.waitForSelector('dialog[open]')
    await shot('reward-'+width)
    const [file]=await Promise.all([page.waitForEvent('download'),page.click('#save')])
    await file.saveAs(out+'reward.png')
    const png=readFileSync(out+'reward.png')
    assert(png.length>10000)
    assert.equal(png.toString('ascii',1,4),'PNG')
    await page.keyboard.press('Escape')
    await open('index.html')
    await page.click('.go')
    for(let i=1;i<=4;i++){
      assert(page.url().endsWith('#scene-'+i))
      await page.click('#scene-'+i+' .next')
    }
    await page.waitForSelector('dialog[open]')
  }
  assert.deepEqual(errors,[])
  console.log('Chrome passed · README, scenes, PNG export and four viewport sizes')
}finally{await browser.close()}
