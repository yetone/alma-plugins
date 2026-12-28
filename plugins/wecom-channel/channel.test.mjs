import test from 'node:test'
import assert from 'node:assert/strict'
import { activateWithSocket } from './main.mjs'

test('WeCom subscription, private/group routing, delivery receipts and disposal', async t => {
  let socket, channel, disposed
  const inbox = []
  class Socket {
    constructor(url) { this.url = url; socket = this }
    send(json) { this.last = JSON.parse(json) }
    emit(frame) { this.onmessage({data: JSON.stringify(frame)}) }
    ack(errcode = 0) { this.emit({headers:this.last.headers, errcode}) }
    close() { this.closed = true }
  }
  const plugin = await activateWithSocket({
    channels:{register(c){ channel=c; return {receive:m=>inbox.push(m),dispose(){disposed=true}} }},
    commands:{register(){return {dispose(){}}}},
    storage:{secrets:{get:async()=>JSON.stringify({botId:'bot',secret:'test'})}},
    logger:console, ui:{showNotification(){}}
  }, Socket)
  t.after(()=>plugin?.dispose())
  assert.equal(socket.url,'wss://openws.work.weixin.qq.com')
  socket.onopen()
  assert.equal(socket.last.cmd,'aibot_subscribe')
  assert.deepEqual(socket.last.body,{bot_id:'bot',secret:'test'})
  socket.ack()
  await new Promise(setImmediate)
  for(const type of ['single','group']) {
    socket.emit({cmd:'aibot_msg_callback',headers:{req_id:type},body:{
      msgid:type,chattype:type,chatid:'room',from:{userid:'alice'},msgtype:'text',text:{content:'你好'}
    }})
  }
  await new Promise(setImmediate)
  assert.deepEqual(inbox.map(m=>[m.kind,m.chatId,m.sender.id,m.text,m.account]),[
    ['private','alice','alice','你好','bot'],['group','room','alice','你好','bot']])
  const send = ()=>channel.send({account:'bot',chatId:'room',kind:'group',text:'回答'})
  const delivered = send()
  await new Promise(setImmediate)
  assert.equal(socket.last.cmd,'aibot_send_msg')
  assert.deepEqual(socket.last.body,{chatid:'room',msgtype:'markdown',markdown:{content:'回答'}})
  socket.ack()
  await delivered
  const failed = send()
  await new Promise(setImmediate)
  socket.ack(40001)
  await assert.rejects(failed,/40001/)
  await plugin.dispose()
  assert.ok(disposed && socket.closed)
})
