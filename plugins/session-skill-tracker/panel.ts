export const html = `
<meta charset="utf-8">
<style>
*{box-sizing:border-box}body{margin:0;padding:16px;color:var(--alma-foreground);background:var(--alma-background);font:13px/1.55 system-ui;font-variant-numeric:tabular-nums}header,.line{display:flex;justify-content:space-between;align-items:center;gap:8px}button{font:inherit;color:inherit;border:1px solid var(--alma-border);background:var(--alma-card);border-radius:8px;padding:4px 10px;cursor:pointer}button:hover{background:var(--alma-accent)}small,footer,#state{color:var(--alma-muted-foreground);font-size:12px}section{background:var(--alma-muted);padding:14px;border-radius:12px;margin:14px 0}strong{display:block;font-size:26px;letter-spacing:-.5px}details{border-bottom:1px solid var(--alma-border);padding:13px 0}summary{list-style:none;cursor:pointer}summary::-webkit-details-marker{display:none}b{overflow-wrap:anywhere;font-weight:600}em{font-style:normal;white-space:nowrap;font-weight:600}i{display:block;background:var(--alma-muted);height:5px;border-radius:5px;margin:8px 0;overflow:hidden}i span{display:block;height:100%;background:#509c91;border-radius:5px}footer,#state{margin-top:14px}details[open] summary{margin-bottom:8px}details[open] b:before{content:'▾ '}details:not([open]) b:before{content:'▸ '}
nav{display:flex;gap:4px;background:var(--alma-muted);padding:3px;border-radius:10px;margin-top:14px}nav button{flex:1;background:transparent;border:0}nav button[aria-pressed=true]{background:var(--alma-card);box-shadow:0 1px 3px #0002;font-weight:600}code{display:block;overflow-wrap:anywhere;user-select:all;cursor:text;background:var(--alma-muted);padding:8px;margin:5px 0;border-radius:6px;font:12px/1.5 monospace}body.tools i span{background:#7488d3}#state:empty{display:none}
nav button{padding:6px 2px;white-space:nowrap;font-size:12px}pre,p{white-space:pre-wrap;overflow-wrap:anywhere;font-size:12px}pre{padding:8px;background:var(--alma-muted);border-radius:6px}body.calls i span{background:#bb8750}
</style>
<header><b>本会话用量</b><button id="refresh">刷新</button></header>
<nav><button id="skills" aria-pressed="true">Skills</button><button id="tools" aria-pressed="false">Tools</button><button id="calls" aria-pressed="false">Calls</button></nav>
<div id="state" role="status">正在读取…</div><main></main>
<footer>按 o200k_base 估算。Tools 逐项统计名称、描述和参数结构的 JSON。Skills 和 Calls 分别累计加载内容和其他工具返回值。各页独立计算占比。</footer>
<script>
const main=document.querySelector('main'), state=document.querySelector('#state')
const fmt=n=>n.toLocaleString('zh-CN'), date=t=>t?new Date(t).toLocaleString('zh-CN'):'未知'
function add(parent,tag,text,cls){const el=document.createElement(tag);if(text)el.textContent=text;if(cls)el.className=cls;parent.append(el);return el}
function request(){alma.postMessage({type:'refresh'})}
document.querySelector('button').onclick=request
let current, expanded=new Set(),mode='skills',data={}
const skills=document.querySelector('#skills'),tools=document.querySelector('#tools')
const calls=document.querySelector('#calls')
calls.onclick=()=>{mode='calls';render()}
skills.onclick=()=>{mode='skills';render()}
tools.onclick=()=>{mode='tools';render()}
alma.onMessage(msg=>{
 if(msg.id!==current){expanded.clear();current=msg.id;data={}}
 if(msg.status==='正在读取…' && data.rows){state.textContent=msg.status;return}
 data=msg;render()
})
function render(){
 const skill=mode==='skills',unit=skill?'Skill':'工具',action=skill?'加载':'调用'
 const defs=mode==='tools'
 document.body.className=mode
 calls.setAttribute('aria-pressed',String(mode==='calls'))
 calls.textContent='Calls'+(data.tools?' ×'+data.tools.length:'')
 skills.setAttribute('aria-pressed',String(skill));tools.setAttribute('aria-pressed',String(defs))
 skills.textContent='Skills'+(data.rows?' ×'+data.rows.length:'')
 tools.textContent='Tools'+(data.definitions?' ×'+data.definitions.length:'')
 main.replaceChildren()
 if(data.status){state.textContent=data.status;return}
 if(defs && !data.definitions){state.textContent='候选目录读取失败，请刷新重试。';return}
 const rows=(skill?data.rows:defs?data.definitions:data.tools)||[]
 state.textContent=defs?'本机候选目录 · 无法确认本轮实际发送了哪些工具。下方合计不代表本轮上下文占用。':rows.length?'':'本会话还没有'+unit+'记录。'
 if(!rows.length)return
 const sum=k=>rows.reduce((n,r)=>n+r[k],0),total=sum('tokens')
 const box=add(main,'section');add(box,'small',defs?'候选定义合计 · Tokens':'累计返回 · Tokens');add(box,'strong','≈ '+fmt(total));add(box,'div',rows.length+' 个'+unit+(defs?'':' · '+sum('count')+' 次'+action)+' · '+fmt(sum('chars'))+' 字符')
 for(const r of rows){
  const key=mode+':'+r.name
  const item=add(main,'details'),summary=add(item,'summary'),line=add(summary,'div','','line')
  item.open=expanded.has(key);item.ontoggle=()=>{if(item.isConnected)item.open?expanded.add(key):expanded.delete(key)}
  add(line,'b',r.name);add(line,'em','≈ '+fmt(r.tokens)+' tokens')
  const pct=total?r.tokens/total*100:0;add(add(summary,'i'),'span').style.width=pct+'%'
  if(defs){
   add(summary,'small',fmt(r.chars)+' 字符 · '+pct.toFixed(1)+'%')
   add(item,'p',r.description||'未提供描述')
   add(item,'small','输入参数 · JSON Schema')
   add(item,'pre',JSON.stringify(r.inputSchema,null,2)||'未提供参数结构')
   continue
  }
  add(summary,'small',r.count+' 次'+action+' · '+fmt(r.chars)+' 字符 · '+pct.toFixed(1)+'%'+(r.errors?' · '+r.errors+' 次报错':''))
  if(skill){
   add(item,'small',r.paths.length?'加载目录 · 点击选中路径':'加载记录未提供目录')
   for(const path of r.paths){const code=add(item,'code',path);code.onclick=()=>{const s=window.getSelection();s.selectAllChildren(code)}}
  }
  add(item,'small','首次 '+date(r.first));add(item,'br');add(item,'small','最近 '+date(r.last))
 }
}
alma.postMessage({type:'ready'})
</script>`
