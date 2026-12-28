import test from 'node:test'
import assert from 'node:assert/strict'
import { activateWithSocket } from './main.mjs'

test('configure, heartbeat, reconnect and private Unicode delivery', async t => {
  const commands = {}, inputs = ['bot','test'], timers = new Map()
  let socket, channel, stored
  class Socket {
    constructor() { socket = this; this.frames = [] }
    send(data) {
      const frame = JSON.parse(data)
      this.frames.push(frame)
      this.onmessage({data:JSON.stringify({headers:frame.headers,errcode:0})})
    }
    close() {}
  }
  const globals = {setInterval:record,setTimeout:record,
    clearInterval:id=>timers.delete(id),clearTimeout:id=>timers.delete(id)}
  function record(fn,ms) { timers.set(fn,ms); return fn }
  for (const [key,value] of Object.entries(globals)) {
    const original = globalThis[key]
    globalThis[key] = value
    t.after(()=>{globalThis[key]=original})
  }
  const plugin = await activateWithSocket({
    commands:{register(id,c){commands[id]=c.handler;return {dispose(){}}}},
    channels:{register(c){channel=c;return {dispose(){}}}},
    storage:{secrets:{get:async()=>stored,set:async(k,v)=>{stored=v}}},
    logger:{info(){},warn(){},debug(){}},ui:{showInputBox:async()=>inputs.shift(),showNotification(){}}
  }, Socket)
  assert.equal(commands.status(),'企业微信未配置')
  await commands.configure()
  assert.deepEqual(JSON.parse(stored),{botId:'bot',secret:'test'})
  await socket.onopen()
  assert.equal(commands.status(),'企业微信已连接')
  const [[ping,ms]] = timers
  assert.equal(ms,30000)
  ping()
  assert.equal(socket.frames.at(-1).cmd,'ping')
  const old = socket
  old.onclose()
  await assert.rejects(channel.send({chatId:'alice',text:'fail'}))
  const [[retry,delay]] = timers
  assert.ok(delay>=1000 && delay<1500)
  timers.delete(retry)
  retry()
  assert.notEqual(socket,old)
  await socket.onopen()
  const text = '中'.repeat(1365)+'😀'
  await channel.send({account:'bot',kind:'private',chatId:'alice',text})
  const parts = socket.frames.slice(1)
  assert.equal(parts.length,2)
  assert.ok(parts.every(f=>f.body.chatid==='alice' && Buffer.byteLength(f.body.markdown.content)<=4096))
  assert.equal(parts.map(f=>f.body.markdown.content).join(''),text)
  plugin.dispose()
  assert.equal(timers.size,0)
})
