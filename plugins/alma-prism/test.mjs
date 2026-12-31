import assert from 'node:assert/strict'
import path from 'node:path'
import fs from 'node:fs/promises'
import {EventEmitter} from 'node:events'
import cp from 'node:child_process'
import {syncBuiltinESMExports} from 'node:module'
const sent=[],played=[],commands=new Map()
let handle
const orig=cp.spawn
cp.spawn=(exe,args,...rest)=>{
 if(/ffmpeg.exe$/i.test(exe))return orig(exe,args,...rest)
 assert.match(exe,/PrismLayer.exe$/)
 played.push(args[1])
 const p=new EventEmitter();p.stdout=new EventEmitter();p.stdin=new EventEmitter()
 p.stdin.write=()=>{};p.stdin.end=()=>{p.exitCode=0;p.emit('close')}
 setTimeout(()=>p.stdout.emit('data','visible\nopened 1920x1080\nplaying 100x100\n'),10)
 return p
}
syncBuiltinESMExports()
const {activate}=await import('./main.js')
const storagePath=await fs.mkdtemp(path.join(process.env.TEMP,'prism9-')),extensionPath=process.cwd()
await fs.mkdir(storagePath,{recursive:true})
const img=path.join(storagePath,'sample.jpg')
const demo=path.resolve(process.argv[2])
cp.execFileSync('ffmpeg.exe',['-loglevel','error','-i',demo,'-frames:v','1',img],{windowsHide:true})
const videos=['a','b','c'].map(v=>path.join(storagePath,v+'.mp4'))
for(const v of videos)await fs.copyFile(demo,v)
cp.execFileSync=()=>{throw Error('no Steam')}
delete process.env['ProgramFiles(x86)'];delete process.env.ProgramFiles;syncBuiltinESMExports()
const settings={general:{theme:'dark'},themeConfig:{styles:{}}}
global.fetch=async(url,options)=>{
 if(url.endsWith('/settings')&&options?.body)for(const [k,v] of Object.entries(JSON.parse(options.body)))Object.assign(settings[k],v)
 return Response.json(url.endsWith('/settings')?settings:[])
}
const map=new Map([['gallery',[img,...videos]]])
const boot=()=>activate({extensionPath,storagePath,logger:{info:()=>{}},storage:{local:{get:async(k,d)=>map.get(k)??d,set:async(k,v)=>map.set(k,v),delete:async k=>map.delete(k)}},ui:{createToolbarButton:()=>null,createPanel:({html})=>{new Function([...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(x=>x[1]).join('\n'));return {postMessage:m=>sent.push(m),onMessage:f=>{handle=f},dispose(){}}}},commands:{register:(id,fn)=>{commands.set(id,fn)}}})
await fs.copyFile(img,path.join(storagePath,'gallery-original.jpg'))
let plugin=await boot()
const manifest=JSON.parse(await fs.readFile('manifest.json','utf8'))
assert.deepEqual([...commands.keys()].sort(),manifest.contributes.commands.map(x=>x.id).sort())
await handle({type:'ready'})
await handle({type:'mode',mode:'light'})
assert.equal(settings.general.theme,'light')
await commands.get('restore')()
assert.equal(settings.general.theme,'dark')
await commands.get('restore')()
assert.equal(map.has('before'),false)
console.log(sent.filter(m=>m.kind==='error'));const list=sent.find(m=>m.kind==='list').list
settings.ui={sidebarWidth:262,artifactPanelWidth:406.66663}
const native=(op,width)=>handle({type:'nativePanel',op,width})
await native('set',314)
assert.equal(settings.ui.sidebarWidth,314)
assert.equal(sent.at(-1).undo,true)
await native('set',335)
await native('set',9999)
assert.equal(sent.at(-1).kind,'nativeError')
assert.equal(settings.ui.sidebarWidth,335)
await native('undo')
assert.deepEqual(settings.ui,{sidebarWidth:262,artifactPanelWidth:406.66663})
assert.equal(sent.at(-1).undo,false)
console.log('native OK')
const vids=list.filter(x=>x.play),pic=list.find(x=>x.local&&!x.play)
console.log('gallery',list.length,'videos',vids.length)
assert(vids.length===3&&list.every(x=>x.play||x.local||['aurora'].includes(x.id)))
const click=x=>handle({type:'choose',id:x.id,eco:false})
await click(pic)
assert.equal(map.get('currentPicture'),pic.id)
assert.equal(settings.general.theme,'dark')
await click(vids[0])
await new Promise(r=>setTimeout(r,100))
assert.equal(settings.themeConfig.styles['custom:alma-prism-night'].background,'')
const original=map.get('pausedWallpaper')['custom:alma-prism-night']
const writes=[]
const fetchMock=global.fetch
global.fetch=async(url,options)=>{
 const res=await fetchMock(url,options)
 if(options?.body&&url.endsWith('/settings'))writes.push(settings.themeConfig.styles['custom:alma-prism-night'].background)
 return res
}
const waitFor=async fn=>{for(let i=0;i<100;i++){if(fn())return;await new Promise(r=>setTimeout(r,25))}assert.fail('timeout')}
for(let i=0;i<3;i++){
 const n=played.length
 await plugin.dispose()
 assert.equal(settings.themeConfig.styles['custom:alma-prism-night'].background,'')
 plugin=await boot()
 await waitFor(()=>played.length>n)
 await new Promise(r=>setTimeout(r,50))
 assert.equal(map.get('pausedWallpaper')['custom:alma-prism-night'],original)
}
assert(!writes.includes(original))
console.log('3 reloads, no static writes PASS')
await handle({type:'reading',value:true})
const bg=()=>settings.themeConfig.styles['custom:alma-prism-night'].background
assert.match(bg(),/reading-[01].jpg$/)
assert((await fs.stat(bg())).size>100)
const zones=values=>handle({type:'zones',values})
await zones([0,50,100,35])
assert.deepEqual(map.get('zones'),[0,50,100,35])
const day=settings.themeConfig.styles['custom:alma-prism-day'].background
assert(day.endsWith('-day.jpg'))
assert((await fs.stat(day)).size>100)
assert.notDeepEqual(await fs.readFile(day),await fs.readFile(bg()))
await zones([0,50,100,0])
assert.equal(bg(),'')
await zones([100,100,100,100])
assert.match(bg(),/reading-[01].jpg$/)
console.log('zones and dark/light PASS')
await handle({type:'reading',value:false})
assert.equal(bg(),'')
await handle({type:'reading',value:true})
await handle({type:'layerOff'})
assert.equal(bg(),original)
await click(vids[0])
await handle({type:'reading',value:false})
console.log('frame, disable, restore PASS')
await Promise.all([click(vids[1]),click(vids[2]),click(list[0])])
assert.equal(map.get('currentPicture'),'aurora')
assert(settings.themeConfig.styles['custom:alma-prism-night'].background)
await Promise.all([click(pic),click(vids[1]),click(vids[2])])
assert.equal(played.at(-1),videos[2])
await handle({type:'layerOff'})
assert.deepEqual(sent.filter(x=>x.kind==='error'),[])
const fallback=bg()
await click(vids[0])
await waitFor(()=>bg()==='')
await plugin.dispose()
map.set('layer2',{...map.get('layer2'),id:'missing-video'})
plugin=await boot()
await waitFor(()=>bg()===fallback&&!map.has('pausedWallpaper'))
await handle({type:'layerOff'})
console.log('missing video fallback PASS')
settings.themeConfig.styles.external={background:'keep.jpg'}
await handle({type:'restore'})
assert.equal(settings.themeConfig.styles.external.background,'keep.jpg')
assert.equal(settings.themeConfig.darkTheme,null)
assert.equal(settings.general.theme,'dark')
assert.equal(map.has('before'),false)
await plugin.dispose()
await fs.rm(storagePath,{recursive:true,force:true})
console.log('PASS')
