import { randomUUID } from 'node:crypto'
import WebSocket from './ws.cjs'

const endpoint = 'wss://openws.work.weixin.qq.com'

function connect(context, channel, {botId, secret}, Socket) {
  let socket, retry, heartbeat, opening, stopped = false, ready = false, attempts = 0
  const pending = new Map()

  function request(cmd, body) {
    return new Promise((resolve, reject) => {
      const req_id = randomUUID()
      const finish = error => {
        clearTimeout(timer)
        pending.delete(req_id)
        if (error) reject(error)
        else resolve()
      }
      const timer = setTimeout(() => finish(new Error(cmd + ' 回执超时')), 10000)
      pending.set(req_id, finish)
      try { socket.send(JSON.stringify({cmd, headers:{req_id}, body})) }
      catch { finish(new Error('企微发送失败')) }
    })
  }

  function disconnect(reconnect) {
    ready = false
    clearTimeout(opening)
    clearTimeout(retry)
    clearInterval(heartbeat)
    const old = socket
    socket = undefined
    for (const finish of pending.values()) finish(new Error('企微连接中断'))
    old?.close()
    if (reconnect && !stopped) {
      const delay = Math.min(60000, 1000 * 2 ** attempts++) + Math.random()*500
      context.logger.warn('企微连接中断，将重连')
      retry = setTimeout(open, delay)
    }
  }

  async function receive(body) {
    const user = body.from?.userid
    const group = body.chattype === 'group'
    const chatId = group ? body.chatid : user
    const text = body.msgtype === 'text' ? body.text?.content : undefined
    if (!user || !chatId || !body.msgid || !text?.trim()) return
    if (!group && body.chattype !== 'single') return
    await channel.receive({
      id:body.msgid, account:botId, chatId, kind:group ? 'group' : 'private',
      sender:{id:user}, text, mentioned:group
    })
  }

  function open() {
    if (stopped) return
    let ws
    try { ws = socket = new Socket(endpoint) }
    catch { disconnect(true); return }
    opening = setTimeout(() => disconnect(true), 15000)
    ws.onerror = ws.onclose = event => {
      if (socket !== ws) return
      context.logger.warn('企微 WebSocket 异常 ' + (event?.code ?? event?.error?.code ?? '连接失败'))
      disconnect(true)
    }
    ws.onopen = async () => {
      if (socket !== ws) return
      clearTimeout(opening)
      try {
        await request('aibot_subscribe', {bot_id:botId, secret})
      } catch (error) {
        if (socket !== ws) return
        context.logger.error(error.message)
        disconnect(![40001,40013,40014,40078].includes(error.code))
        return
      }
      if (socket !== ws) return
      ready = true
      attempts = 0
      context.logger.info('企业微信已连接')
      heartbeat = setInterval(() => {
        request('ping').then(() => {
          if (socket === ws) context.logger.debug('企微心跳已确认')
        }, () => { if (socket === ws) disconnect(true) })
      }, 30000)
    }
    ws.onmessage = ({data}) => {
      if (socket !== ws) return
      let frame
      try { frame = JSON.parse(data) } catch { return }
      if (!frame) return
      if (frame.cmd === 'aibot_msg_callback') {
        if (ready && frame.body) receive(frame.body).catch(() => context.logger.error('Alma 接收企微消息失败'))
      } else if (frame.cmd === 'aibot_event_callback') {
        if (frame.body?.event?.eventtype === 'disconnected_event') {
          context.logger.warn('企微连接被其他客户端替代，请检查重复登录')
          disconnect(false)
        }
      } else if (typeof frame.errcode === 'number') {
        const code = frame.errcode
        pending.get(frame.headers?.req_id)?.(code === 0 ? null :
          Object.assign(new Error('企微错误码 ' + code), {code}))
      }
    }
  }
  open()
  return {
    get ready() { return ready },
    async send({account, chatId, text}) {
      if (!ready || (account && account !== botId)) throw new Error('企微账号未连接')
      // Keep Markdown under 4096 UTF-8 bytes without splitting Unicode code points.
      let content = '', bytes = 0
      const sendPart = () => request('aibot_send_msg', {chatid:chatId,msgtype:'markdown',markdown:{content}})
      for (const char of text) {
        const size = Buffer.byteLength(char)
        if (bytes + size > 4096) {
          await sendPart()
          content = ''
          bytes = 0
        }
        content += char
        bytes += size
      }
      if (content) await sendPart()
    },
    dispose() { stopped = true; disconnect(false) }
  }
}

export async function activate(context) {
  return activateWithSocket(context, WebSocket)
}

export async function activateWithSocket(context, Socket) {
  const secrets = context.storage.secrets
  const saved = await secrets.get('credentials')
  let client, disposed = false
  const channel = context.channels.register({
    id:'wecom', name:'企业微信', maxLength:4096,
    async send(message) {
      if (!client) throw new Error('请先配置企业微信')
      await client.send(message)
    }
  })
  function start(credentials) {
    if (disposed) return
    client?.dispose()
    client = connect(context, channel, credentials, Socket)
  }
  if (saved) {
    try { start(JSON.parse(saved)) }
    catch { context.logger.error('请重新配置企业微信') }
  }
  const configure = context.commands.register('configure', {
    title:'企业微信：配置机器人',
    async handler() {
      const botId = (await context.ui.showInputBox({title:'企业微信',prompt:'Bot ID'}))?.trim()
      if (!botId || disposed) return
      const secret = (await context.ui.showInputBox({title:'企业微信',prompt:'Secret',password:true}))?.trim()
      if (!secret || disposed) return
      await secrets.set('credentials', JSON.stringify({botId,secret}))
      start({botId,secret})
      context.ui.showNotification('配置已保存，正在连接企业微信')
    }
  })
  const status = context.commands.register('status', {
    title:'企业微信：连接状态',
    handler() {
      const message = !client ? '企业微信未配置' : client.ready ? '企业微信已连接' : '企业微信未连接，请查看插件日志'
      context.ui.showNotification(message)
      return message
    }
  })
  return { dispose() {
    if (disposed) return
    disposed = true
    client?.dispose()
    configure.dispose()
    status.dispose()
    channel.dispose()
  }}
}
