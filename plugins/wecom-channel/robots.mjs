import { randomUUID } from 'node:crypto'
import { mountPanel } from './panel.mjs'

function loadBots(raw) {
  if (!raw) return []
  const saved = JSON.parse(raw)
  // Preserve the original channel key, including its Alma permissions and bot binding.
  const bots = saved?.botId ? [{...saved,id:'wecom',name:'企业微信'}] : saved?.bots
  if (!Array.isArray(bots) || bots.some(b => !b || !/^[a-zA-Z0-9_-]{1,64}$/.test(b.id ?? '') ||
      [b.botId,b.secret,b.name].some(s => typeof s !== 'string' || !s.trim())) ||
      ['id','botId'].some(key => new Set(bots.map(b => b[key])).size !== bots.length)) {
    throw new Error('企业微信配置异常，已停止加载以保护原配置')
  }
  return bots
}

export async function manage(context, connect) {
  const {storage:{secrets},ui} = context
  let bots = loadBots(await secrets.get('credentials'))
  let disposed = false, editing = false
  const live = new Map()
  const commands = []
  const notify = message => { ui.showNotification(message); return message }

  function stop(id) {
    const entry = live.get(id)
    if (!entry) return
    live.delete(id)
    entry.client?.dispose()
    entry.channel.dispose()
  }

  function start(bot) {
    let entry = live.get(bot.id)
    if (!entry) {
      const channel = context.channels.register({
        id:bot.id, name:bot.name, maxLength:4096,
        async send(message) {
          if (!entry?.client || live.get(bot.id) !== entry) throw new Error('企微渠道已关闭')
          await entry.client.send(message)
        }
      })
      entry = {channel}
      live.set(bot.id,entry)
    }
    entry.client?.dispose()
    entry.client = connect(entry.channel,bot)
  }

  function dispose() {
    disposed = true
    for (const command of commands.reverse()) command.dispose()
    for (const id of live.keys()) stop(id)
  }

  async function save(next) {
    if (disposed) return false
    await secrets.set('credentials',JSON.stringify({bots:next}))
    bots = next
    return !disposed
  }

  const actions = new Map()
  function edit(id,title,action) {
    const run = async options => {
      if (disposed) return
      if (editing) return notify('请先完成当前的机器人配置')
      editing = true
      try { return await action(options) }
      finally { editing = false }
    }
    actions.set(id,run)
    commands.push(context.commands.register(id,{title,handler:()=>run({})}))
  }

  async function choose(title) {
    if (!bots.length) { notify('企业微信未配置'); return }
    const id = await ui.showQuickPick(bots.map(b => ({
      label:b.name,description:b.id,value:b.id
    })),{title})
    if (!disposed) return bots.find(b => b.id === id)
  }

  async function inputName(current) {
    const name = (await ui.showInputBox({title:'企业微信',prompt:'渠道卡片名称，例如 企业微信 · 客服',value:current}))?.trim()
    if (!name || disposed) return
    if (bots.some(b => b.name === name && b.name !== current)) {
      notify('该名称已使用，请选择不同的渠道名称')
      return
    }
    return name
  }

  try {
    for (const bot of bots) start(bot)
    edit('configure','企业微信：添加机器人或更新密钥',async ({target,add}) => {
      const botId = target?.botId ?? (await ui.showInputBox({title:add?'添加企业微信机器人':'企业微信',prompt:add?'新机器人的 Bot ID':'Bot ID（已有 ID 将更新密钥）'}))?.trim()
      if (!botId || disposed) return
      const old = bots.find(b => b.botId === botId)
      if (add && old) return notify('该机器人已存在，请在对应卡片上更新密钥')
      const secret = (await ui.showInputBox({title:old?.name ?? '新增企业微信机器人',prompt:'Secret',password:true}))?.trim()
      if (!secret || disposed) return
      const name = old?.name ?? await inputName()
      if (!name || disposed) return
      const bot = {id:old?.id ?? 'wecom-' + randomUUID(),botId,secret,name}
      if (!await save(old ? bots.map(b => b === old ? bot : b) : [...bots,bot])) return
      start(bot)
      notify(name + ' 已保存，正在连接')
    })
    edit('rename','企业微信：重命名渠道',async ({target}) => {
      const old = target ?? await choose('选择要重命名的渠道')
      if (!old) return
      const name = await inputName(old.name)
      if (!name || name === old.name) return
      const bot = {...old,name}
      if (!await save(bots.map(b => b === old ? bot : b))) return
      stop(old.id)
      start(bot)
      notify('渠道已重命名为 ' + name)
    })
    edit('remove','企业微信：移除机器人',async ({target}) => {
      const bot = target ?? await choose('选择要移除的机器人')
      if (!bot || await ui.showConfirmDialog('移除「' + bot.name + '」并删除其本地凭据？重新添加需重新绑定。',{confirmLabel:'移除'}) !== true) return
      if (!await save(bots.filter(b => b !== bot))) return
      stop(bot.id)
      notify('已移除 ' + bot.name)
    })
    commands.push(context.commands.register('status',{
      title:'企业微信：连接状态',
      handler() {
        return notify(bots.map(b => b.name + (live.get(b.id)?.client?.ready ? '已连接' : '未连接')).join('\n') || '企业微信未配置')
      }
    }))
    mountPanel(context,commands,()=>bots.map(({id,name})=>({
      id,name,ready:!!live.get(id)?.client?.ready
    })),message=>{
      if (message?.type === 'add') return actions.get('configure')({add:true})
      const target = bots.find(b=>b.id === message?.id)
      if (!target || !['rotate','remove','rename'].includes(message.type)) return
      return actions.get(message.type === 'rotate' ? 'configure' : message.type)({target})
    })
    return {dispose}
  } catch (error) {
    dispose()
    throw error
  }
}
