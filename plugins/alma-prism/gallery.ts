import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {createHash} from 'node:crypto'
import path from 'node:path'
import fs from 'node:fs/promises'
export async function pickMedia(){
 const cmd="[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);Add-Type -AssemblyName System.Windows.Forms;$d=New-Object Windows.Forms.OpenFileDialog;$d.Filter='Wallpaper|*.jpg;*.jpeg;*.png;*.webp;*.mp4;*.webm';$d.Multiselect=$false;try{if($d.ShowDialog() -eq 'OK'){[Console]::Write($d.FileName)}}finally{$d.Dispose()}"
 const {stdout}=await promisify(execFile)(path.join(process.env.SystemRoot!,'System32','WindowsPowerShell','v1.0','powershell.exe'),['-NoProfile','-STA','-Command',cmd],{windowsHide:true,timeout:180000})
 return stdout
}
export async function media(file:string){
 if(!/^[a-z]:[\\/]/i.test(file)||!/\.(jpe?g|png|webp|mp4|webm)$/i.test(file))throw Error('请选择本机图片或视频')
 const full=await fs.realpath(file)
 if(!/^[a-z]:[\\/]/i.test(full)||path.extname(full).toLowerCase()!==path.extname(file).toLowerCase()||!(await fs.stat(full)).isFile())throw Error('本地文件不可用')
 const id='local-'+createHash('sha256').update(full).digest('hex').slice(0,24)
 const video=/\.(mp4|webm)$/i.test(full)?full:undefined
 return {id,title:path.basename(full),local:true,video,cover:video?undefined:full,file:full}
}
