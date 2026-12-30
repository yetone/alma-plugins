import {spawn} from 'node:child_process'
import {createHash, randomUUID} from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

const MB=1024*1024
const single=192*MB, budget=512*MB
const namePattern=/^[a-f0-9]{64}(\.[a-f0-9-]{36}\.part)?\.mp4$/

async function binaries(){
 for(const part of (process.env.PATH||'').split(path.delimiter)){
  const dir=part.replace(/^"|"$/g,'')
  if(!/^[a-z]:[\\/]/i.test(dir))continue
  const ff=path.join(dir,'ffmpeg.exe'),probe=path.join(dir,'ffprobe.exe')
  try{
   if((await fs.stat(ff)).isFile()&&(await fs.stat(probe)).isFile())return {ff,probe}
  }catch{}
 }
 throw Error('缺少 FFmpeg 或 ffprobe，请改用原画')
}

async function execute(bin:string,args:string[],signal:AbortSignal,progress?:(s:string)=>void){
 signal.throwIfAborted()
 return new Promise<string>((resolve,reject)=>{
  const p=spawn(bin,args,{stdio:['ignore','pipe','ignore'],windowsHide:true,shell:false})
  let out='',failed=false
  const cancel=()=>{failed=true;p.kill()}
  const timer=setTimeout(cancel,progress?600000:15000)
  signal.addEventListener('abort',cancel,{once:true})
  p.stdout.on('data',chunk=>{
   out=(out+chunk.toString()).slice(-8192)
   if(progress)progress(out)
  })
  p.on('error',()=>{failed=true})
  p.on('close',code=>{
   clearTimeout(timer)
   signal.removeEventListener('abort',cancel)
   if(code||failed||signal.aborted)reject(Error('视频处理失败，可切换原画重试'))
   else resolve(out)
  })
 })
}

async function reserve(folder:string,keep:string){
 const files=[]
 for(const entry of await fs.readdir(folder,{withFileTypes:true})){
  if(!entry.isFile()||!namePattern.test(entry.name))continue
  const file=path.join(folder,entry.name),stat=await fs.lstat(file)
  if(!stat.isFile())continue
  files.push({file,stat})
 }
 let total=files.reduce((a,x)=>a+x.stat.size,0)
 for(const {file,stat} of files.sort((a,b)=>a.stat.mtimeMs-b.stat.mtimeMs)){
  const partial=file.endsWith('.part.mp4')
  if(file===keep||(partial?Date.now()-stat.mtimeMs<3600000:total+single<=budget))continue
  try{await fs.unlink(file);total-=stat.size}catch{}
 }
 const space=await fs.statfs(folder)
 if(total+single>budget||space.bavail*space.bsize<single+100*MB)throw Error('缓存空间不足，请改用原画')
}

export async function ecoVideo(root:string|null,id:string,input:string,storage:string,signal:AbortSignal,progress:(pct:number)=>void,keep=''){
 if(!(root?/^\d+$/:/^local-[a-f0-9]{24}$/).test(id)||! /\.(mp4|webm)$/i.test(input))throw Error('无效的工坊视频')
 const source=await fs.realpath(input)
 const expected=root?path.join(await fs.realpath(root),id,path.basename(input)):input
 if(path.relative(expected,source)!=='')throw Error('视频路径超出工坊目录')
 const stat=await fs.stat(source)
 if(!stat.isFile())throw Error('无效的视频文件')
 const folder=path.join(await fs.realpath(storage),'eco-v1')
 await fs.mkdir(folder,{recursive:true})
 if((await fs.lstat(folder)).isSymbolicLink()||path.relative(folder,await fs.realpath(folder)))throw Error('缓存目录不安全')
 const key=createHash('sha256').update(JSON.stringify([source,stat.size,stat.mtimeMs])).digest('hex')
 const target=path.join(folder,key+'.mp4')
 const temp=path.join(folder,key+'.'+randomUUID()+'.part.mp4')
 const {ff,probe}=await binaries()
 const common=['-v','error','-protocol_whitelist','file','-f','mov']
 async function duration(file:string){
  const value=Number(await execute(probe,[...common.slice(0,-1),/\.webm$/i.test(file)?'matroska':'mov','-show_entries','format=duration','-of','csv=p=0',file],signal))
  if(!Number.isFinite(value)||value<=0||value>600)throw Error('低负载模式只支持时长明确且不超过 10 分钟的 MP4')
  return value
 }
 const length=await duration(source)
 const cached=await fs.lstat(target).catch(()=>null)
 if(cached){
  if(!cached.isFile())throw Error('缓存路径不可用')
  const sec=await duration(target).catch(()=>0)
  if(sec>0&&Math.abs(sec-length)<0.5){
   await fs.utimes(target,new Date(),new Date()).catch(()=>{})
   return target
  }
  signal.throwIfAborted()
  if(target===keep)throw Error('请先关闭动态层再重试')
  await fs.unlink(target)
 }
 await reserve(folder,keep)
 let last=-1
 try{
  await execute(ff,['-nostdin','-n','-progress','pipe:1','-filter_threads','2',...common.slice(0,-1),/\.webm$/i.test(source)?'matroska':'mov','-threads','3','-i',source,
   '-map','0:v:0','-an','-sn','-dn','-map_metadata','-1','-vf',"fps='min(30,source_fps)',scale='min(1920,iw)':'min(1080,ih)':force_original_aspect_ratio=decrease:force_divisible_by=2,setsar=1",
   '-c:v','libx264','-preset','veryfast','-crf','21','-threads','4','-pix_fmt','yuv420p','-fs',String(single-MB),temp],signal,out=>{
    const us=[...out.matchAll(/out_time_us=(\d+)/g)].pop()
    const pct=Math.min(99,Math.floor(Number(us?.[1]||0)/10000/length))
    if(pct>last){last=pct;progress(pct)}
   })
  if((await fs.stat(temp)).size>single||Math.abs(await duration(temp)-length)>=0.5)throw Error('视频过大或转码不完整，请改用原画')
  signal.throwIfAborted()
  await fs.rename(temp,target)
  return target
 }finally{await fs.unlink(temp).catch(()=>{})}
}
