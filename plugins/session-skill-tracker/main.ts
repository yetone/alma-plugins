import { countTokens } from './tokenizer.js'
import { html } from './panel'
type Row = {tokens:number, chars:number, name:string, count:number, first:number, last:number, errors:number, paths:string[]}
export function collect(messages:any[], id:string, includeTools=true) {
  const seen = new Set<string>()
  const skills = new Map<string,Row>(), tools = new Map<string,Row>()
  for (const record of messages) {
    if (record.threadId && record.threadId !== id) continue
    const message = record.message ?? record
    if (message.role !== 'assistant') continue
    for (const part of message.parts ?? []) {
      const tool = part.type === 'dynamic-tool' ? part.toolName : part.type?.match(/^tool-(.+)$/)?.[1]
      const failed = part.state === 'output-error'
      if (!tool || (!failed && part.state !== 'output-available') || part.preliminary) continue
      const skill = tool === 'Skill'
      if (!skill && !includeTools) continue
      const result = failed ? part.errorText : part.output
      const text = typeof result === 'string' ? result : JSON.stringify(result ?? '')
      const name = skill ? !failed && text.match(/^# Skill: ([^\r\n]+)/)?.[1].trim() : tool
      if (!name || (part.toolCallId && seen.has(part.toolCallId))) continue
      if (part.toolCallId) seen.add(part.toolCallId)
      const rows = skill ? skills : tools
      const row:Row = rows.get(name) ?? {name,tokens:0,chars:0,count:0,first:0,last:0,errors:0,paths:[]}
      if (skill) {
        const path = text.match(/^\*\*Skill Directory:\*\* *\x60([^\x60\r\n]+)\x60/m)?.[1]
        if (path && !row.paths.includes(path)) row.paths.push(path)
      }
      const time = new Date(part.executionStartedAt ?? record.timestamp ?? record.createdAt).getTime()
      row.count++
      if (failed) row.errors++
      row.tokens += countTokens(text, {disallowedSpecial: new Set()})
      row.chars += Array.from(text).length
      if (Number.isFinite(time)) {
        row.first = Math.min(row.first || time,time)
        row.last = Math.max(row.last,time)
      }
      rows.set(name,row)
    }
  }
  const sorted = (map:Map<string,Row>) => Array.from(map.values()).sort((a,b)=>b.tokens-a.tokens)
  return {rows:sorted(skills),tools:sorted(tools)}
}

export async function activate(context: any) {
  type Definition = {name:string,description:string,inputSchema:unknown,chars:number,tokens:number}
  let cache:Definition[]|undefined, expires=0
  async function catalog(force:boolean) {
    if (!force && cache && Date.now()<expires) return cache
    const port=process.env.ALMA_PORT || '23001'
    if (!/^\d+$/.test(port)) throw new Error('端口无效')
    const res=await fetch('http://127.0.0.1:'+port+'/api/tools/list',{redirect:'error',signal:AbortSignal.timeout(5000)})
    if (!res.ok) throw new Error('无法获取候选工具')
    const {tools}=await res.json()
    if (!Array.isArray(tools)) throw new Error('工具目录格式错误')
    const result:Definition[]=tools.map(({name,description,inputSchema}:any)=>{
      const text=JSON.stringify({name,description,inputSchema})
      return {name,description,inputSchema,chars:Array.from(text).length,tokens:countTokens(text,{disallowedSpecial:new Set()})}
    })
    cache=result.sort((a,b)=>b.tokens-a.tokens)
    expires=Date.now()+60000
    return cache
  }
  async function summary(threadId?: string, includeTools=true) {
    const id = threadId || (await context.chat.getActiveThread())?.id
    if (!id) throw new Error('请先打开会话')
    if (typeof id !== 'string' || !/^[\w-]+$/.test(id)) throw new Error('会话 ID 无效')
    const port = process.env.ALMA_PORT || '23001'
    if (!/^\d+$/.test(port)) throw new Error('端口无效')
    const url = `http://127.0.0.1:${port}/api/threads/${id}/messages`
    const messages: any[] = []
    const pages = new Set<string>()
    for (;;) {
      const response = await fetch(`${url}?limit=50&offset=${messages.length}`, {redirect: 'error', signal: AbortSignal.timeout(10000)})
      if (!response.ok) throw new Error('读取会话失败')
      const page = await response.json()
      if (!Array.isArray(page)) throw new Error('消息格式不支持')
      if (!page.length) break
      if (pages.has(page[0].id)) throw new Error('分页重复')
      pages.add(page[0].id)
      messages.push(...page)
      if (page.length < 50) break
    }
    return collect(messages, id, includeTools)
  }
  const command = context.commands.register('summary', async (id?:string)=>(await summary(id,false)).rows)
  const icon = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5"/></svg>'
  const panel = context.ui.createPanel({id:'usage', title:'Skills & Tools', icon, html})
  const badge = context.ui.createStatusBarItem({id:'skills',alignment:'left',priority:10})
  badge.icon = icon
  badge.text = 'Skills ×…'
  badge.command = context.id + '.open'
  badge.tooltip = '查看本会话的 Skills 和 Tools'
  badge.show()
  let active = '', revision = 0, ready = false
  let timer:ReturnType<typeof setTimeout> | undefined
  async function refresh(force=false) {
    const ticket = ++revision
    try {
      const id = active || (await context.chat.getActiveThread())?.id
      if (ticket !== revision) return
      if (!id) {
        badge.text = 'Skills ×–'
        badge.tooltip = '请先打开会话'
        return panel.postMessage({status:'请先打开会话'})
      }
      active = id
      if (ready) panel.postMessage({id,status:'正在读取…'})
      const [data,definitions] = await Promise.all([summary(id),catalog(force).catch(()=>null)])
      if (ticket !== revision) return
      badge.text = 'Skills ×' + data.rows.length
      const tokens=(items:{tokens:number}[])=>'≈ '+items.reduce((s,r)=>s+r.tokens,0).toLocaleString('zh-CN')+' tokens'
      const names=data.rows.slice(0,4).map(r=>r.name).join('、')+(data.rows.length>4?'…':'')
      badge.tooltip = [names || '尚未加载 Skill',
        'Skill 加载 · '+tokens(data.rows),
        definitions ? '候选工具 '+definitions.length+' 个 · 定义合计 '+tokens(definitions) : '候选目录暂不可用',
        '本会话调用 '+data.tools.reduce((s,r)=>s+r.count,0)+' 次 · 返回 '+tokens(data.tools),
        '实际发送清单未知 · 点击查看详情'].join('\n')
      if (ready) panel.postMessage({id,...data,definitions})
    } catch {
      if (ticket !== revision) return
      badge.text = 'Skills ×–'
      badge.tooltip = '读取失败，点击重试'
      panel.postMessage({id:active,status:'读取失败，请刷新重试。'})
    }
  }
  function select(id:string) {
    if (id !== active) {
      badge.text = 'Skills ×…'
      badge.tooltip = '正在读取本会话'
    }
    active = id
    clearTimeout(timer)
    return refresh()
  }
  const bridge = panel.onMessage((msg:any)=>{
    if (msg?.type === 'ready' || msg?.type === 'refresh') { ready = true; return refresh(msg.type === 'refresh') }
  })
  const open = context.commands.register('open',async ()=>{
    panel.show()
    const before = revision
    const id = (await context.chat.getActiveThread())?.id
    if (before === revision) await select(id || active)
  })
  const switcher = context.events.on('thread.activated',({threadId}:any)=>{void select(threadId)})
  function schedule(event:any) {
    const id = event.context?.threadId ?? event.threadId
    if (active && id && id !== active) return
    clearTimeout(timer)
    timer = setTimeout(refresh,600)
  }
  const received = context.events.on('chat.message.didReceive',schedule)
  const finished = context.events.on('tool.didExecute',(event:any)=>{
    schedule(event)
  })
  void refresh()
  return {dispose(){
    revision++; clearTimeout(timer)
    for (const item of [finished,received,switcher,open,badge,bridge,panel,command]) item.dispose()
  }}
}
