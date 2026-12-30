import {media,pickMedia} from './gallery'
import {nativeStill} from './nativeStill'
import {layer} from './layer'
import fs from 'node:fs/promises'
import path from 'node:path'
import {runtime} from './runtime'
import {palette,normalizeGlass,normalizeSurfaces} from './palette'
import {execFileSync} from 'node:child_process'
async function workshopRoot(){
 if(process.platform!=='win32')return null
 const libraries=new Set<string>()
 try{
   const reg=path.join(process.env.SystemRoot!,'System32','reg.exe')
   const value=execFileSync(reg,['query','HKCU\\Software\\Valve\\Steam','/v','SteamPath'],{encoding:'utf8',windowsHide:true,timeout:1500})
   const home=value.match(/REG_SZ\s+(.+)/)?.[1].trim()
   if(home&&/^[A-Za-z]:[\\/]/.test(home))libraries.add(path.normalize(home))
 }catch{}
 for(const base of [process.env['ProgramFiles(x86)'],process.env.ProgramFiles]){
   if(base)libraries.add(path.join(base,'Steam'))
 }
 for(const steam of Array.from(libraries)){
   const vdf=await fs.readFile(path.join(steam,'steamapps','libraryfolders.vdf'),'utf8').catch(()=>'')
   for(const m of vdf.matchAll(/"path"\s+"([A-Za-z]:[\\/][^"]+)"/gi))libraries.add(path.normalize(m[1]))
 }
 for(const lib of libraries){
   const dir=path.join(lib,'steamapps','workshop','content','431960')
   if((await fs.readdir(dir).catch(()=>[])).some(id=>/^\d+$/.test(id)))return dir
 }
 return null
}
const icon='<svg fill="none" stroke="currentColor" stroke-width="1.7" viewBox="0 0 24 24"><path d="M12 3 2 20h20L12 3Zm0 0v12m-10 5 10-5 10 5"/></svg>'
const api=async(url:string,data?:any,method='PUT')=>{
 const port=process.env.ALMA_PORT||'23001'
 if(!/^\d{1,5}$/.test(port)||Number(port)<1||Number(port)>65535)throw Error('Alma 端口无效')
 const res=await fetch('http://127.0.0.1:'+port+'/api/'+url,{redirect:'error',signal:AbortSignal.timeout(12000),...(data?{method,headers:{'Content-Type':'application/json'},body:JSON.stringify(data)}:{})})
 if(!res.ok)throw Error(url+' HTTP '+res.status)
 return res.json() as Promise<any>
}
const clamp=(n:number,max=100)=>Math.max(0,Math.min(max,Math.round(+n||0)))
export async function activate(c:any){
 if(process.platform!=='win32'){
   c.logger.info('Alma Prism requires Windows. No changes made.')
   return {dispose(){}}
 }
 const {root:installDir,sharp}=runtime(c.extensionPath)
 const root=await workshopRoot()
 const local=c.storage.local, folder=c.storagePath
 await fs.mkdir(folder,{recursive:true})

 const [studio,glass]=await Promise.all(['studio.html','glass.html'].map(file=>fs.readFile(path.join(c.extensionPath,file),'utf8')))
 const panel=c.ui.createPanel({id:'studio',icon,title:'棱镜',html:studio.replace('<!--glass-->',()=>glass)})
 const send=(obj:any)=>panel.postMessage(obj)
 const items=new Map<string,any>()
 async function scan(){
 const fresh=new Map<string,any>()
 fresh.set('aurora',{id:'aurora',title:'极光 · 内置背景'})
 for(const file of await local.get('gallery',[])){try{const it=await media(file);fresh.set(it.id,it)}catch{}}
 const src=path.join(folder,'source.jpg'),prior=path.join(folder,'gallery-original.jpg')
 if(await fs.stat(prior).catch(()=>null))fresh.set('saved',{id:'saved',title:'原来的静态背景',cover:prior})
 else if(await fs.stat(src).catch(()=>null))fresh.set('saved',{id:'saved',title:'原来的静态背景',cover:src})
 if(root)for(const id of (await fs.readdir(root).catch(()=>[])).filter(x=>/^\d+$/.test(x))){
 try{
 const dir=path.join(root,id),p=JSON.parse((await fs.readFile(path.join(dir,'project.json'),'utf8')).replace(/^\uFEFF/,''))
 p.type=String(p.type).toLowerCase();if(p.type!=='video'&&p.type!=='image')continue
 const files=await fs.readdir(dir)
 const cover=files.find(x=>/^preview\.(jpg|png|gif|webp)$/i.test(x))
 const movie=p.type==='video'&&files.find(x=>/\.(mp4|webm)$/i.test(x))
 if(cover&&(movie||p.type==='image'))fresh.set(id,{id,title:String(p.title||id).slice(0,100),type:p.type,cover:path.join(dir,cover),video:movie&&path.join(dir,movie)})
 }catch{}
 }
 items.clear();for(const [id,it] of fresh)items.set(id,it)
 return [...items.values()].map(({id,title,type,video})=>({id,title,type,play:!!video}))
 }
 const fx=await layer(c,send,scan,items,api,root!,sharp,installDir)
 fx.layout(normalizeGlass(await local.get('studioGlass',{})))
 const ids=['custom:alma-prism-night','custom:alma-prism-day']
 const defaults={blur:4,depth:50,tone:85,mode:'system'}
 async function colorsOnly(input:any){
   const prevOpts=await local.get('options',defaults)
   const surfaces=normalizeSurfaces(input)
   const cfg=(await api('settings')).themeConfig
   const themes=await api('custom-themes')
   const updates=ids.map((key,i)=>{
     const theme=palette(i===0,surfaces.depth,surfaces)
     const prev=themes.find((x:any)=>x.name===theme.name)
     if(!prev?.id || cfg?.pluginThemeId || key!==(i===0?cfg?.darkTheme:cfg?.lightTheme))
       throw Error('请先应用棱镜双主题，再单独调整配色')
     return {url:'custom-themes/'+prev.id,prev,theme}
   })
   const changed=[]
   try{
     for(const u of updates){
       await api(u.url,u.theme)
       changed.push(u)
       const after=await api(u.url)
       if(Object.entries(u.theme.base30).some(([key,val])=>after.base30?.[key]!==val))
         throw Error('主题颜色回读失败')
     }
     await local.set('options',{...prevOpts,...surfaces})
   }catch(error){
     const results=await Promise.allSettled(changed.map(({url,prev})=>api(url,{base30:prev.base30,base16:prev.base16})))
     if(results.some(v=>v.status==='rejected'))throw Error('配色保存与回滚未完成，请检查两套主题')
     throw error
   }
 }
 async function saveAppearance(old:any){
 const cfg=old.themeConfig||{}
 if(!await local.get('before',null))await local.set('before',{general:{theme:old.general?.theme||'system'},themeConfig:{darkTheme:cfg.darkTheme??null,lightTheme:cfg.lightTheme??null,pluginThemeId:cfg.pluginThemeId??null,styles:Object.fromEntries(ids.map(k=>[k,cfg.styles?.[k]||{background:''}]))}})
 }
 async function apply(opts:any=defaults,frame?:Buffer){
 await fx.off();const old=await api('settings'),cfg=old.themeConfig||{}
 const mode=['dark','light','system'].includes(opts.mode)?opts.mode:'system'
 const blur=clamp(opts.blur,30),depth=clamp(opts.depth),tone=clamp(opts.tone)
 const themes=await api('custom-themes'),styles={...cfg.styles}
 const ver=Date.now()
 const original=path.join(folder,'source.jpg')
 if(frame)await sharp(frame,{limitInputPixels:40000000}).resize(2560,1600,{fit:'inside',withoutEnlargement:true}).jpeg({quality:95}).toFile(original)
 const src=opts.reset?null:await fs.readFile(original).catch(()=>null)
 const records=[]
 for(const [i,key] of ids.entries()){
 const d=i===0,t=palette(d,depth,opts)
 const prev=themes.find((v:any)=>v.name===t.name)
 const bg=path.join(folder,'prism-'+ver+'-'+i+'.jpg')
 const svg='<svg width="1920" height="1200" xmlns="http://www.w3.org/2000/svg"><defs><linearGradient id="a" x2="1" y2="1"><stop stop-color="'+(d?'#101633':'#d9f6ff')+'"/><stop offset=".54" stop-color="'+(d?'#4954a1':'#99bcff')+'"/><stop offset="1" stop-color="'+(d?'#16133b':'#fff0fa')+'"/></linearGradient></defs><rect width="1920" height="1200" fill="url(#a)"/>'+Array.from({length:36},(_,j)=>'<path d="M-50 '+(520+j*24)+' Q620 '+(1450-j*30)+' 1130 '+(550+j*13)+' T2100 '+(350-j*15)+'" stroke="'+(j<18?'#62ecff':'#b798ff')+'" stroke-width="24" stroke-opacity=".18" fill="none"/>').join('')+'</svg>'
 let img=sharp(src||Buffer.from(svg)).resize(1920,1200,{fit:'cover'})
 if(blur)img=img.blur(blur)
 await img.composite([{input:{create:{width:1920,height:1200,channels:4,background:d?{r:15,g:15,b:20,alpha:1-tone/100}:{r:244,g:247,b:251,alpha:1-tone/100}}}}]).jpeg({quality:91}).toFile(bg)
 styles[key]={chrome:'',square:false,font:'',background:bg}
 records.push(await api('custom-themes'+(prev?'/'+prev.id:''),t,prev?'PUT':'POST'))
 }
 await saveAppearance(old)
 await api('settings',{general:{theme:mode},themeConfig:{darkTheme:ids[0],lightTheme:ids[1],pluginThemeId:null,styles}})
 await local.set('options',{mode,blur,tone,reset:!!opts.reset,...normalizeSurfaces({...opts,depth})})
 // Keep the last image available in the gallery.
 const protectedFiles=new Set(Object.values((await local.get('before',null))?.themeConfig?.styles||{}).map((s:any)=>s.background))
 for(const f of await fs.readdir(folder))if(!protectedFiles.has(path.join(folder,f))&&/^prism-\d+-[01]\.jpg$/.test(f)&&!f.startsWith('prism-'+ver+'-'))await fs.unlink(path.join(folder,f)).catch(()=>{})
 return {applied:true,mode,records:records.length}
 }
 async function restore(){
 const before=await local.get('before',null)
 if(!before)return {restored:false}
 const current=await api('settings')
 const styles={...current.themeConfig?.styles,...before.themeConfig.styles}
 await api('settings',{...before,themeConfig:{...before.themeConfig,styles}})
 await local.delete('before')
 return {restored:true}
 }
 let busy=false
 async function lock(fn:any){if(busy)throw Error('请等当前操作完成');busy=true;try{return await fn()}finally{busy=false}}
 const actions:any={zones:(v?:any)=>fx.zones(v),reading:(v?:boolean)=>lock(()=>fx.reading(v)),panes:async(enabled:boolean)=>{if(typeof enabled!=='boolean')enabled=!(await local.get('studioGlass',{})).paneEnabled;const g=normalizeGlass({...await local.get('studioGlass',{}),paneEnabled:enabled});await local.set('studioGlass',g);fx.layout(g);send({kind:'paneSwitch',enabled});return g},startLayer:async(id:string,eco?:boolean)=>{await fx.run(id,typeof eco==='boolean'?eco:undefined);return fx.state()},stopLayer:fx.off,layerState:fx.state,open:()=>{panel.show();return {open:true}},apply:()=>lock(async()=>apply(await local.get('options',defaults))),restore:()=>lock(async()=>{await fx.off();return restore()}),check:async()=>({count:(await scan()).length,sharp:!!sharp(),active:(await api('settings')).themeConfig?.darkTheme===ids[0]})}
 let closed=false,picking=false,serial=0,queue=Promise.resolve()
 const snapshot=()=>[...items.values()].map(({id,title,video,local})=>({id,title,play:!!video,local:!!local}))
 async function updateList(){
   send({kind:'list',list:snapshot(),opts:{...await local.get('options',defaults),mode:(await api('settings')).general.theme},current:await local.get('currentPicture','saved')})
 }
 async function remember(file:string){
   const entry=await media(file)
   const files:string[]=await local.get('gallery',[])
   await local.set('gallery',[entry.file,...files.filter(x=>x!==entry.file)])
   await scan();await updateList()
   return entry
 }
 function choose(m:any){
   const job=++serial
   fx.interrupt()
   queue=queue.then(async()=>{
     if(job!==serial)return
     if(m.type==='restore'){const r=await actions.restore();send({kind:'ok',text:r.restored?'已还原原有外观':'没有还原点'});return}
     if(m.type==='reconnect'){await scan();await fx.run('');return}
     if(m.type==='layerOff'){await fx.off();return}
     let it=items.get(m.id)
     if(!it)throw Error('壁纸已失效，请刷新图库')
     if(m.type==='capture'){
       const jpg=await nativeStill(root!,it,Number(m.seconds))
       if(job!==serial)return
       const file=path.join(folder,'Frame-'+Date.now()+'.jpg')
       await fs.writeFile(file,jpg,{flag:'wx'})
       it=await remember(file)
     }
     if(job!==serial)return
     if(it.video){
       await fx.run(it.id,m.eco===true)
     }else{
       const saved=items.get('saved')
       if(saved?.cover===path.join(folder,'source.jpg')){
         const prior=path.join(folder,'gallery-original.jpg')
         await fs.copyFile(saved.cover,prior,1)
         saved.cover=prior
       }
       const frame=it.cover?await sharp(it.cover,{limitInputPixels:40000000}).rotate().resize(2560,1600,{fit:'inside',withoutEnlargement:true}).jpeg({quality:95}).toBuffer():undefined
       if(job!==serial)return
       const opts=await local.get('options',defaults)
       const mode=(await api('settings')).general.theme
       await lock(()=>apply({...opts,mode,tone:m.tone??opts.tone,blur:m.blur??opts.blur,reset:it.id==='aurora'},frame))
       await local.set('currentPicture',it.id)

       if(job===serial)await updateList()
     }
     if(job===serial)send({kind:'chosen',id:it.id,text:it.video?'已切换视频':'已应用聊天背景'})
   }).catch(e=>{if(job===serial)send({kind:'error',text:e.message})})
   return queue
 }


 // Only sidebarWidth has been verified to resize the live native view.
 async function nativePanel(op='read',value?:number){
   const ui=(await api('settings')).ui||{}
   const old=ui.sidebarWidth
   const valid=(n:any)=>Number.isFinite(n)&&n>=100&&n<=1600
   const baseline=await local.get('originalSidebar',null)
   if(op==='set'||op==='undo'){
     const width=op==='undo'?baseline:value
     if(!valid(old)||!valid(width)||(op==='set'&&(!Number.isInteger(width)||Number(width)<220||Number(width)>480)))throw Error('栏宽不可用，请刷新后重试')
     if(!valid(baseline))await local.set('originalSidebar',old)
     await api('settings',{ui:{sidebarWidth:width}})
     if((await api('settings')).ui?.sidebarWidth!==width)throw Error('Alma 未确认栏宽，请重新读取')
     if(op==='undo')await local.delete('originalSidebar')
     ui.sidebarWidth=width
   }
   send({kind:'nativePanel',left:valid(ui.sidebarWidth)?ui.sidebarWidth:null,right:valid(ui.artifactPanelWidth)?ui.artifactPanelWidth:null,undo:valid(await local.get('originalSidebar',null)),op})
 }
 const sub=panel.onMessage(async(m:any)=>{
 try{
 const it=items.get(m.id)
 if(['choose','capture','layerOff','restore','reconnect'].includes(m.type))await choose(m)
 else if(m.type==='nativePanel'){
   try{await lock(()=>nativePanel(m.op,m.width))}
   catch(e:any){send({kind:'nativeError',text:e.message})}
 }
 else if(m.type==='browse'&&!picking){
   picking=true
   const before=serial
   try{const file=await pickMedia();if(file&&!closed){const entry=await remember(file);if(!closed&&before===serial)await choose({...m,type:'choose',id:entry.id})}}
   finally{picking=false;send({kind:'browseEnd'})}
 }
 else if(m.type==='mode'&&['system','dark','light'].includes(m.mode)){
   await lock(async()=>{await saveAppearance(await api('settings'));await api('settings',{general:{theme:m.mode}})})
   await local.set('options',{...await local.get('options',defaults),mode:m.mode})
 }
 else if(m.type==='refresh'){await scan();await updateList()}
 else if(m.type==='zones')await fx.zones(m.values)
 else if(m.type==='reading'&&typeof m.value==='boolean')await actions.reading(m.value)
 else if(m.type==='tune')await fx.tune(m)
 else if(m.type==='glassSave'){const g=normalizeGlass(m.glass);fx.layout(g);await local.set('studioGlass',g)}
 else if(m.type==='colorsOnly'){
   await lock(()=>colorsOnly(m.surfaces))
   send({kind:'ok',text:'已更新棱镜双主题配色，壁纸保持不变'})
 }
 else if(m.type==='ready'){
 send({kind:'glassInit',glass:normalizeGlass(await local.get('studioGlass',{})),surfaces:normalizeSurfaces(await local.get('options',defaults))})
 fx.report()
 await nativePanel().catch(()=>send({kind:'nativeError',text:'无法读取原生栏宽'}))
 await scan();await updateList()
 }else if(m.type==='thumb'&&it&&it.id!=='aurora'){
 try{
 const src=it.cover||await nativeStill(root!,it,0)
 const data=await sharp(src,{limitInputPixels:40000000}).resize(240,145).jpeg().toBuffer()
 send({kind:'thumb',id:m.id,data:data.toString('base64')})
 }catch{}
 }
 }catch(e:any){send({kind:'error',text:e.message})}
 })
 const btn=c.ui.createToolbarButton({id:'prism',icon,tooltip:'棱镜 · 壁纸与外观',onClick:()=>panel.toggle()})
 const regs=Object.keys(actions).map(k=>c.commands.register(k,actions[k]))
 return {async dispose(){closed=true;serial++;fx.interrupt();await queue;await fx.close();for(const h of [sub,btn,panel,...regs])h?.dispose()}}
}
