import {readFileSync,writeFileSync,mkdirSync,copyFileSync,readdirSync} from 'node:fs'
import assert from 'node:assert/strict'
import {marked} from 'marked'

const read = file => readFileSync(file,'utf8')
const source = read('../README.md')
  .replaceAll('https://j1nray.github.io/OfflineComicsPC/', 'index.html')
  .replaceAll('src="website/assets/', 'src="assets/')
const tour = source.match(/<!-- tour -->([\s\S]*?)<!-- \/tour -->/)?.[1]
assert(tour,'Missing README tour')
const chapters = tour.trim().split(/^### /m).slice(1).map((chunk,i)=>{
  const [heading,story,...tips] = chunk.trim().split(/\r?\n\s*\r?\n/)
  const id = 'scene-'+(i+1)
  assert(heading.endsWith('](index.html#'+id+')') && story && tips.length,heading)
  const title = heading.slice(4,heading.indexOf(']')).trim()
  return {id,num:'0'+(i+1),title,story:marked.parse(story),tips:marked.parse(tips.join('\n\n'))}
})
assert.equal(chapters.length,4)
assert.equal(source.match(/id="user-content-panel-\d+"/g)?.length,4)
mkdirSync('dist/assets',{recursive:true})
for(const file of readdirSync('assets')){
  if(/\.(svg|webp|js|css)$/.test(file)) copyFileSync('assets/'+file,'dist/assets/'+file)
}

// Only render checked-in Markdown. The same links work on Pages and from disk.
const preview=marked.parse(source)
  .replace(/<(h[1-4])>([^<]+)<\/\1>/g,(_,tag,title)=>{
    const id=title.toLowerCase().replace(/[^\p{L}\p{N} _-]/gu,'').replaceAll(' ','-')
    return '<'+tag+' id="'+id+'">'+title+'</'+tag+'>'
  })
writeFileSync('dist/readme.html',read('src/preview.html').replace('{{preview}}',()=>preview))

const menu=chapters.map(({id,num,title})=>
  `<a href="#${id}"><span>${num}</span>${title}</a>`).join('\n')
const scenes=chapters.map(({id,num,title,story,tips},i)=>
  `<section id="${id}" aria-labelledby="heading-${num}">
  <div class="cut"><div class="panel" role="img" aria-label="${title}"></div><b>${num}</b></div>
  <div class="words"><h2 id="heading-${num}">${title}</h2>${story}
  <div class="tip"><strong>阅读提示</strong>${tips}</div>
  <a class="next" href="#${chapters[i+1]?.id || 'print'}">${i===3?'收藏全篇':'下一格'} →</a></div>
</section>`).join('\n')
// A file:// image drawn to a canvas would prevent local PNG export.
const artwork='data:image/webp;base64,'+readFileSync('assets/panels.webp').toString('base64')
const page=read('src/site.html').replace('{{menu}}',menu).replace('{{scenes}}',()=>scenes).replace('{{artwork}}',artwork)
assert(!page.includes('{{'))
writeFileSync('dist/index.html',page)
console.log('README → 4 scenes, index.html + readme.html')
