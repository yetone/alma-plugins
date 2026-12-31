export function normalizeSurfaces(input:any={}){
 const limit=(key:string,initial=0,max=100)=>Math.max(0,Math.min(max,Number.isFinite(+input?.[key])?Math.round(+input[key]):initial))
 return {side:limit('side'),entry:limit('entry'),card:limit('card'),edge:limit('edge'),depth:limit('depth',50)}
}
export function normalizeGlass(input:any={}){
 const limit=(key:string,initial:number,min:number,max:number)=>Math.max(min,Math.min(max,Number.isFinite(+input?.[key])?Math.round(+input[key]):initial))
 return {mist:limit('mist',12,0,28),fill:limit('fill',68,42,95),radius:limit('radius',16,0,28),rim:limit('rim',22,0,65),
   paneGap:limit('paneGap',6,0,20),paneOuter:limit('paneOuter',9,0,24),paneCurve:limit('paneCurve',12,0,28),
   paneLeft:limit('paneLeft',245,0,800),paneRight:limit('paneRight',415,0,800),paneEnabled:input?.paneEnabled===true}
}
export function palette(d:boolean,depth=50,controls:any={}){
 const list=(d?'f2f2f5 09090b 0e0e11 16161c 1c1c22 262732 323340 414452 868699 a4a7b7 c4c4ce 383a49 ff8496 ffbacf f698da 70dfc2 89edaf 669df6 8ab4f8 76dce9 51c7be ffda86 ffc469 f7a476 bca6fa 967de1':
 '0f172a e9eff8 f4f7fb dbe6f6 eaf0fa e1e9f6 d9e4f4 c4cee0 63758b 46576e 566880 ccd8eb b72848 9a3760 9b3574 09695b 13643c 2563eb 255aab 06677a 05675e 825400 894500 a44114 673eb0 59389a').split(' ').map(v=>'#'+v)
 const b:any=Object.fromEntries('white darker_black black black2 one_bg one_bg2 one_bg3 grey grey_fg grey_fg2 light_grey line red baby_pink pink green vibrant_green blue nord_blue cyan teal yellow sun orange purple dark_purple'.split(' ').map((k,i)=>[k,list[i]]))
 function mix(x:string,y:string,t:number){return '#'+[1,3,5].map(i=>Math.round(parseInt(x.slice(i,i+2),16)*(1-t)+parseInt(y.slice(i,i+2),16)*t).toString(16).padStart(2,'0')).join('')}
 const s=normalizeSurfaces({...controls,depth})
 if(d){
   b.darker_black=mix(b.darker_black,b.blue,s.side*.0011)
   b.black2=mix(b.black2,b.blue,s.card*.0013)
   b.one_bg2=mix(b.one_bg2,b.blue,s.entry*.0015)
   b.one_bg3=mix(b.one_bg3,b.blue,s.entry*.0015)
   b.grey=mix(b.grey,b.nord_blue,s.edge*.003)
 }else{
   b.darker_black=mix(b.darker_black,b.blue,s.entry*.0007)
 }
 Object.assign(b,{statusline_bg:b.darker_black,lightbg:b.one_bg2,pmenu_bg:b.blue,folder_bg:b.blue,chat_bubble_bg:mix(d?b.one_bg:b.black,b.blue,s.depth*.0028),chat_bubble_fg:b.white,inline_code_bg:b.black2,inline_code_fg:b.nord_blue})
 const base16=Object.fromEntries([d?b.black2:b.black,b.one_bg2,b.one_bg3,b.grey_fg2,b.light_grey,b.white,b.white,b.white,b.red,b.orange,b.yellow,b.green,b.cyan,b.nord_blue,b.purple,b.pink].map((v,i)=>['base0'+i.toString(16).toUpperCase(),v]))
 return {name:d?'alma-prism-night':'alma-prism-day',displayName:d?'棱镜 · 深空黑曜':'棱镜 · 白昼冷晶',type:d?'dark':'light',base30:b,base16}
}
