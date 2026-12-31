const dialog=document.querySelector('dialog')
const art=document.querySelector('#art')
const canvas=document.querySelector('canvas')
const save=document.querySelector('#save')
const ctx=canvas.getContext('2d')
function label(text,x,y,size,color){
  ctx.fillStyle=color
  ctx.font='bold '+size+'px "Microsoft YaHei", sans-serif'
  ctx.fillText(text,x,y)
}
function showCard(file){
  save.href=canvas.toDataURL('image/png')
  save.download=file+'.png'
  dialog.showModal()
}
const links=[...document.querySelectorAll('aside a')]
const scenes=[...document.querySelectorAll('section')]
function track(){
  const index=Math.max(0,scenes.findLastIndex(el=>el.getBoundingClientRect().top<innerHeight*.52))
  links.forEach((link,i)=>{
    if(i===index)link.setAttribute('aria-current','location')
    else link.removeAttribute('aria-current')
  })
}
addEventListener('scroll',track,{passive:true})
track()
async function collect(){
  if(location.hash!=='#print'){
    if(dialog.open)dialog.close()
    return
  }
  await art.decode()
  if(location.hash!=='#print')return
  ctx.font='bold 30px "Microsoft YaHei", sans-serif'
  const captions=scenes.map(scene=>{
    const lines=['']
    for(const char of scene.querySelector('.words p').textContent){
      if(ctx.measureText(lines.at(-1)+char).width>748)lines.push('')
      lines[lines.length-1]+=char
    }
    return lines
  })
  const rowHeight=518+40*Math.max(...captions.map(lines=>lines.length))
  canvas.width=1740
  canvas.height=138+rowHeight*2
  ctx.fillStyle='#fff4dc'
  ctx.fillRect(0,0,canvas.width,canvas.height)
  label('漫画世界   /   跑掉的最后一页',34,91,58,'#211812')
  label('OFFLINE COMICS     VOL. 01',1160,86,38,'#ce301b')
  captions.forEach((lines,i)=>{
    const col=i%2,row=Math.floor(i/2)
    const x=34+col*848,y=138+row*rowHeight
    ctx.drawImage(art,col*836,row*470,836,470,x,y,824,464)
    label('0'+(i+1),x,y+512,30,'#ce301b')
    lines.forEach((line,n)=>label(line,x+58,y+512+n*40,30,'#211812'))
  })
  showCard('跑掉的最后一页')
}
dialog.onclose=()=>{
  if(location.hash==='#print')history.replaceState(null,'',location.pathname+location.search)
}
addEventListener('hashchange',collect)
collect()
