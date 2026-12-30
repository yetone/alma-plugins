import path from 'node:path'
import fs from 'node:fs'
import {createRequire} from 'node:module'

// Resolve only from Alma's running process or the per-user installation.
// Never search the current directory or a wallpaper folder for executable code.
export function runtime(extensionPath:string,exe=process.execPath,local=process.env.LOCALAPPDATA){
 const bin=path.dirname(exe)
 const candidates=[bin,path.dirname(bin),path.dirname(path.dirname(bin))]
 if(local)candidates.push(path.join(local,'Programs','Alma'))
 const file=(name:string)=>fs.statSync(name,{throwIfNoEntry:false})?.isFile()
 const root=candidates.find(d=>path.isAbsolute(d)&&file(path.join(d,'Alma.exe'))&&file(path.join(d,'alma-server','VERSION')))
 if(!root)throw Error('未找到 Alma 安装目录，请从 Windows 桌面版加载棱镜。')
 const load=createRequire(path.join(extensionPath,'main.js'))
 let image:any
 const sharp=(...args:any[])=>{
   if(!image){
     try{image=load(path.join(root,'alma-server','lib','node_modules','sharp'))}
     catch{throw Error('无法加载 Alma 的 sharp 图片组件，请检查桌面版安装。')}
   }
   return image(...args)
 }
 return {root,sharp}
}
