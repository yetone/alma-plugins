import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import fs from 'node:fs/promises'
import path from 'node:path'
const run=promisify(execFile)

async function binary(){
 for(const dir of (process.env.PATH||'').split(path.delimiter)){
  if(!/^[A-Za-z]:[\\/]/.test(dir))continue
  const file=path.join(dir,'ffmpeg.exe')
  if((await fs.stat(file).catch(()=>null))?.isFile())return file
 }
 throw Error('未找到 FFmpeg，可使用项目封面或手动选择本地视频')
}

// Input is a scanned Workshop item, never a path from the panel.
export async function nativeStill(root:string,item:{id:string,video:string,local?:boolean},seconds:number){
 if(!item||!(item.local?/^local-[a-f0-9]{24}$/:/^\d+$/).test(item.id)||!item.video||!Number.isFinite(seconds)||seconds<0||seconds>86400)throw Error('请选择工坊视频，时间范围为 0 到 86400 秒')
 const folder=item.local?path.dirname(item.video):path.join(await fs.realpath(root),item.id)
 const file=await fs.realpath(item.video)
 if(path.dirname(file)!==folder||!/[.](mp4|webm)$/i.test(file)||!(await fs.stat(file)).isFile())throw Error('请选择工坊目录内的视频')
 const ffmpeg=await binary()
 try{
  const {stdout}=await run(ffmpeg,['-nostdin','-v','error','-protocol_whitelist','file','-f',file.toLowerCase().endsWith('.mp4')?'mov':'matroska','-ss',seconds.toFixed(3),'-threads','2','-i',file,'-an','-sn','-dn','-frames:v','1','-vf','scale=1920:1200:force_original_aspect_ratio=decrease:force_divisible_by=2','-q:v','3','-c:v','mjpeg','-f','image2pipe','pipe:1'],{windowsHide:true,encoding:'buffer',timeout:15000,maxBuffer:3200000})
  if(stdout[0]===255&&stdout[1]===216&&stdout[stdout.length-1]===217)return stdout as Buffer
 }catch{}
 throw Error('截帧失败，请尝试更早的时间或使用项目封面')
}
