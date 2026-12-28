const icon='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 18H8l-5 3V7a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v5M8 10h.1M13 10h.1M18 14v8m-4-4h8"/></svg>'
const html=`<style>
*{box-sizing:border-box}
body{margin:0;padding:18px 14px;font:14px/1.55 system-ui,"Microsoft YaHei",sans-serif;color:inherit}
header,.row,footer{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
header,.row{justify-content:space-between}
h2{margin:0;font-size:17px}
small,p{font-size:12px;opacity:.74;margin:6px 0}
button{cursor:pointer;color:inherit;background:transparent;font:inherit;font-size:13px;border:0;border-radius:7px;padding:6px 9px}
button:hover{background:color-mix(in srgb,currentColor 9%,transparent)}
button:focus-visible{outline:2px solid #279479}
section,#add{width:100%;border:1px solid var(--alma-border,#8885);border-radius:13px;padding:14px;margin:12px 0;text-align:left}
#add{display:flex;gap:12px;align-items:center;border:1px dashed #269978;background:#2699780c}
#add:hover{background:#2699781c}
#add span{background:#13795b;color:white;border-radius:10px;font:22px/34px system-ui;text-align:center;width:34px;flex:none}
strong{font-size:14px;overflow-wrap:anywhere}
small{display:block;margin:2px 0 0}
em{font:12px system-ui;border-radius:20px;background:#bd841322;padding:4px 9px}
em.online{background:#249d7020}
em:before{content:'●';color:#c88923;margin-right:5px}
em.online:before{color:#21a573}
footer{border-top:1px solid var(--alma-border,#8884);padding-top:9px;margin-top:14px;gap:2px}
footer button:last-child{color:#d94c42;margin-left:auto}
</style>
<header><h2>企业微信机器人</h2><button id="refresh">刷新状态</button></header>
<p id="count" aria-live="polite">正在读取连接状态…</p>
<button id="add"><span>＋</span><div><strong>添加机器人</strong><small>使用 Bot ID 和 Secret 新建独立渠道</small></div></button>
<div id="list"></div>
<p>添加后，向新机器人发送一条消息。前往「设置 → 渠道 → Plugins」授权会话并选择 Alma 机器人。</p>
<script>
const send=(type,id)=>alma.postMessage({type,id})
const refresh=()=>send('ready')
document.getElementById('add').onclick=()=>send('add')
document.getElementById('refresh').onclick=refresh
let previous
alma.onMessage(bots=>{
  if(!Array.isArray(bots)||previous===JSON.stringify(bots))return
  previous=JSON.stringify(bots)
  document.getElementById('count').textContent=bots.filter(b=>b.ready).length+' / '+bots.length+' 已连接'
  document.getElementById('list').replaceChildren(...bots.map(bot=>{
    const card=document.createElement('section')
    const row=document.createElement('div')
    row.className='row'
    const name=document.createElement('strong')
    name.textContent=bot.name
    const badge=document.createElement('em')
    badge.textContent=bot.ready?'已连接':'未连接'
    if(bot.ready)badge.className='online'
    row.append(name,badge)
    const actions=document.createElement('footer')
    for(const [type,label] of [['rename','重命名'],['rotate','更新密钥'],['remove','移除']]){
      const button=document.createElement('button')
      button.textContent=label
      button.onclick=()=>send(type,bot.id)
      actions.append(button)
    }
    card.append(row,actions)
    return card
  }))
})
refresh()
setInterval(()=>{if(!document.hidden)refresh()},5000)
</script>`

export function mountPanel(context, resources, snapshot, action) {
  const {ui}=context
  if (!ui.createPanel || !ui.createStatusBarItem) return
  const panel=ui.createPanel({id:'robots', title:'企微管理',icon,html})
  resources.push(panel)
  const update=()=>panel.postMessage(snapshot())
  resources.push(panel.onMessage(async message=>{
    try {
      if (message?.type !== 'ready') await action(message)
    } catch {
      ui.showNotification('操作失败，请检查插件状态后重试',{type:'error'})
    }
    update()
  }))
  resources.push(context.commands.register('manage',{
    title:'企业微信：管理机器人',handler(){panel.show();update()}
  }))
  const item=ui.createStatusBarItem({id:'robots',alignment:'left',priority:100})
  resources.push(item)
  item.text='企微管理'
  item.icon=icon
  item.tooltip='添加和管理企业微信机器人'
  item.command='wecom-channel.manage'
  item.show()
}
