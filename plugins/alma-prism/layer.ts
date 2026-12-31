import {nativeStill} from './nativeStill'
import {ecoVideo} from './eco'
import {spawn} from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs/promises'
export async function layer(c:any,send:any,scan:any,items:any,api:any,root:string,sharp:any,dir:string){

 const local=c.storage.local
 let child:any=null, closed=false, index=0
 let pref=await local.get('layer2',{id:'',on:false,alpha:11,soft:0})
 pref.background=pref.background!==false
 pref.eco=pref.eco===true
 let encoding:AbortController|undefined, current='', preparing=false
 let layoutLine='',confirmed='',tracking=''
 const layout=(g:any)=>{
  layoutLine='layout '+[g.paneEnabled?1:0,g.paneGap,g.paneOuter,g.paneCurve,g.paneLeft,g.paneRight].join(' ')+'\n'
  if(child?.stdin.writable)child.stdin.write(layoutLine)
 }
 const valid=(v:any)=>Array.isArray(v)&&v.length===4&&v.every(x=>Number.isInteger(x)&&x>=0&&x<=100)
 const savedLevels=await local.get('zones',null)
 let levels:number[]=valid(savedLevels)?savedLevels:[100,100,100,100],zoneAck=''
 const writeZones=()=>{if(child?.stdin.writable)child.stdin.write('zones '+levels.slice(0,3).join(' ')+'\n')}
 let zoneQueue=Promise.resolve()
 function zones(v?:any){
   if(v===undefined)return Promise.resolve(levels)
   if(!valid(v))throw Error('区域强度必须在 0 到 100 之间')
   const job=zoneQueue.then(async()=>{
     if(closed)return
     const repaint=levels[3]!==v[3]
     await local.set('zones',v)
     levels=v.slice()
     writeZones()
     if(repaint&&child&&readMode){
       const token=index
       await refreshFrame()
       if(token===index&&!closed&&child&&readMode)await wallpaper(true)
     }
     report()
   })
   zoneQueue=job.catch(()=>{})
   return job.then(()=>levels)
 }
 let status='动态层已关闭'
 const report=(text=status)=>{status=text;if(!closed)send({kind:'layer',text,pref,preparing,confirmed,levels,zoneAck,reading:readMode,readAck,frame:!!frame,running:!!child})}
 const cancel=()=>{encoding?.abort();encoding=undefined;preparing=false}
 const stop=()=>{index++;if(child){const old=child;child=null;old.stdin.end('stop\n');setTimeout(()=>{if(old.exitCode===null)old.kill()},1800).unref()}}
 let pending=Promise.resolve()
 let readMode=await local.get('reading',false)===true,readAck=false,frame='',revision=0
 const framePath=(n:number)=>path.join(c.storagePath,'reading-'+n+'.jpg')
 const day=(p:string)=>p.replace(/\.jpg$/, '-day.jpg')
 const isFrame=(p:string)=>[framePath(0),framePath(1),day(framePath(0)),day(framePath(1))].includes(p)
 let cached:Buffer|undefined
 const writeMode=()=>{if(child?.stdin.writable)child.stdin.write('reading '+(readMode?'1':'0')+'\n')}
 async function refreshFrame(){
   const ticket=++revision
   frame=''
   if(!readMode||!child||levels[3]===0)return
   try{
     const it=items.get(pref.id)
     const jpg=cached??await nativeStill(root,it,0.5).catch(()=>nativeStill(root,it,0))
     if(ticket===revision&&!closed&&child)cached=jpg
     if(ticket!==revision||closed||!child)return
     const cfg=(await api('settings')).themeConfig
     if(ticket!==revision||closed||!child)return
     const dest=framePath(Object.values(cfg.styles||{}).some((x:any)=>x.background===framePath(0)||x.background===day(framePath(0)))?1:0)
     const gain=levels[3]/100
     if(gain===1)await fs.writeFile(dest,jpg)
     else await Promise.all([[dest,22],[day(dest),245]].map(async([file,base])=>{
       await sharp(jpg).linear(gain,Number(base)*(1-gain)).jpeg({quality:92}).toFile(file)
     }))
     if(ticket!==revision||closed||!child)return
     frame=dest
   }catch{if(ticket===revision)report('读取画面失败，聊天区保持纯色')}
 }
 async function reading(value?:boolean){
   if(!child)throw Error('请先播放视频')
   readMode=typeof value==='boolean'?value:!readMode
   writeMode()
   await local.set('reading',readMode)
   const token=index
   await refreshFrame()
   if(token===index&&child&&!closed){await wallpaper(true);report()}
   return {reading:readMode,frame:!!frame}
 }
 function wallpaper(hide:boolean){
 const job=pending.then(async()=>{
 const saved=await local.get('pausedWallpaper',{})
 if(!hide&&!Object.keys(saved).length)return
 const cfg=(await api('settings')).themeConfig
 if(!cfg?.styles)throw Error('主题接口不可用')
 const styles={...cfg.styles}, changes:any={}
 for(const key of ['custom:alma-prism-night','custom:alma-prism-day']){
 const bg=styles[key]?.background
 if(typeof bg!=='string')continue
 const desired=readMode&&frame?(levels[3]<100&&key.endsWith('-day')?day(frame):frame):''
 if(hide&&bg!==desired){
   if(!isFrame(bg)&&(!(key in saved)||bg!==''))saved[key]=bg
   changes[key]=desired
 }
 if(!hide&&(bg===''||isFrame(bg))&&key in saved)changes[key]=saved[key]
 }
 if(Object.keys(changes).length){
 if(hide)await local.set('pausedWallpaper',saved)
 for(const key of Object.keys(changes))styles[key]={...styles[key],background:changes[key]}
 await api('settings',{themeConfig:{styles}})
 const check=(await api('settings')).themeConfig.styles
 for(const key of Object.keys(changes))if(check[key]?.background!==changes[key])throw Error('背景切换失败')
 }
 if(!hide)await local.delete('pausedWallpaper')
 })
 pending=job.catch(()=>{report('背景切换失败，请点击关闭动态层重试')})
 return job
 }
 // Suspend before scanning or transcoding, including upgrades from older versions.
 await wallpaper(!!pref.on).catch(()=>{})
 let request=0
 async function run(id:string,eco=pref.eco===true){
 cancel()
 const attempt=++request
 await fs.access(path.join(c.extensionPath,'PrismLayer.exe')).catch(()=>{throw Error('播放器缺失，请重新解压完整插件包')})
 const version=(await fs.readFile(path.join(dir,'alma-server','VERSION'),'utf8')).split(/\r?\n/)[0].trim()
 if(!/^alma-server 0\.4\.\d+$/.test(version)){report('版本未验证，已保留静态主题');throw Error('当前版本尚未验证，暂用静态主题')}
 if(!id)id=pref.id
 if(!items.has(id))await scan()
 const it=items.get(id)
 if(!it?.video||!(/\.(mp4|webm)$/i.test(it.video)))throw Error('请选择可用视频')
 if(/\.webm$/i.test(it.video))eco=true
 await fs.access(it.video)
 if(closed||attempt!==request)return
 let video=it.video
 if(eco){
  const ac=encoding=new AbortController()
  preparing=true
  report('正在检查低负载缓存…')
  try{
   video=await ecoVideo(it.local?null:root,id,it.video,c.storagePath,ac.signal,pct=>{
    if(!closed&&attempt===request)report('正在生成低负载缓存 · '+pct+'%')
   },current)
  }catch(error:any){
   if(closed||attempt!==request)return
   preparing=false;report(error.message||'无法生成缓存，请改用原画');throw error
  }finally{if(encoding===ac){preparing=false;encoding=undefined}}
  if(closed||attempt!==request)return
 }
 stop()
 const token=index;if(closed||token!==index)return
 pref={...pref,id,on:true,eco}
 await local.set('layer2',pref)
 if(closed||token!==index)return
 report('正在加载整窗视频…')
 revision++;cached=undefined;zoneAck='';frame='';readAck=false;confirmed='';tracking='';current=video
 const p=child=spawn(path.join(c.extensionPath,'PrismLayer.exe'),[path.join(dir,'Alma.exe'),video,String(pref.alpha),String(pref.soft),pref.background?'1':'0'],{windowsHide:true,stdio:['pipe','pipe','ignore']})
 p.stdin.on('error',()=>{})
 writeZones();writeMode();if(layoutLine)p.stdin.write(layoutLine)
 let buffer='',failed=false,visible=false,opened=false
 p.stdout.on('data',data=>{
 if(token!==index)return
 buffer+=data.toString()
 let lines=buffer.split(/\r?\n/);buffer=lines.pop()!
 for(const s of lines){
 c.logger.info('Prism '+s)
 if(s.startsWith('zones ')){zoneAck=s.slice(6);report()}
 if(s.startsWith('reading ')){readAck=s==='reading 1';report()}
 if(s.startsWith('tracking '))tracking=s.slice(9)
 if(s.startsWith('layout ')){confirmed=s;report()}
 if(s.startsWith('opened'))report('视频已加载 · '+s.slice(7))
 if(s.startsWith('playing'))report((eco?'低负载':'原画')+'播放中 · 窗口 '+s.split(' ')[1])
 if(s==='hidden')report('窗口已隐藏或最小化')
 if(s==='frozen')report('失焦暂停 · 已保留画面')
 if(s==='resumed')report('已恢复播放')
 if(s==='visible')report('动态层已显示')
 // Keep the wallpaper suspended while minimized.
 if(s==='visible'||s.startsWith('opened')){if(s==='visible')visible=true;else opened=true
 if(visible&&opened)(async()=>{
   if(readMode&&!frame)await refreshFrame()
   if(token===index&&!closed){await wallpaper(true);report()}
 })().catch(()=>{if(token===index)void off().catch(()=>{})})}
 if(s==='hidden')visible=false
 if(s.includes('error')||s.startsWith('failed')){failed=true;report('无法播放，已回退静态主题')}
 }
 })
 p.on('error',()=>{if(token===index)report('无法启动动态层')})
 p.on('close',()=>{if(token===index){child=null;current='';void wallpaper(false);if(!failed)report('动态层已退出，保留静态主题')}})
 }
 const off=async()=>{request++;cancel();stop();current="";pref.on=false;await wallpaper(false);await local.set('layer2',pref);report('动态层已关闭')}
 const tune=async(m:any)=>{pref.alpha=Math.min(24,Math.max(1,Math.round(+m.alpha||1)));pref.soft=Math.min(14,Math.max(0,Math.round(+m.soft||0)));if(typeof m.background==='boolean')pref.background=m.background;child?.stdin.write(pref.alpha+' '+pref.soft+' '+(pref.background?'1':'0')+'\n');await local.set('layer2',pref)}
 if(pref.on){
   const resume=run(pref.id), attempt=request
   resume.catch(async(e:any)=>{
     if(closed||request!==attempt||child)return
     await wallpaper(false).catch(()=>{})
     report(e.message||'动态层不可用，保留静态主题')
   })
 }
 return {zones,reading,interrupt:()=>{request++;cancel()},layout,run,off,tune,report,state:()=>({status,tracking,confirmed,levels,zoneAck,reading:readMode,readAck:!!child&&readAck,frame:!!child&&!!frame,running:!!child,eco:pref.eco,preparing,background:pref.background}),close:async()=>{closed=true;revision++;request++;cancel();stop();await zoneQueue;await pending}}
}
