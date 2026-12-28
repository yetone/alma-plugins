import test from 'node:test'
import assert from 'node:assert/strict'
import {activateWithSocket} from './main.mjs'

test('legacy binding survives add, same-chat routing, rotation, reload and selective removal', async t => {
  const channels = new Map(), commands = {}, answers = [], sockets = []
  let saved = JSON.stringify({botId:'first',secret:'old'}), choice, confirm = false
  class Socket {
    constructor(){sockets.push(this);this.frames=[]}
    send(data){
      const frame=JSON.parse(data)
      this.frames.push(frame)
      this.onmessage({data:JSON.stringify({headers:frame.headers,errcode:0})})
    }
    incoming(){
      this.onmessage({data:JSON.stringify({cmd:'aibot_msg_callback',body:{
        msgid:'same',chattype:'single',from:{userid:'alice'},msgtype:'text',text:{content:'hi'}
      }})})
    }
    close(){this.closed=true}
  }
  const context={
    storage:{secrets:{get:async()=>saved,set:async(k,v)=>{saved=v}}},
    channels:{register(c){
      assert.ok(!channels.has(c.id))
      c.inbox=[]
      channels.set(c.id,c)
      return {receive:m=>c.inbox.push(m),dispose:()=>channels.delete(c.id)}
    }},
    commands:{register(id,c){commands[id]=c.handler;return {dispose(){}}}},
    ui:{showInputBox:async()=>answers.shift(),showNotification(){},
      showQuickPick:async()=>choice,showConfirmDialog:async()=>confirm},
    logger:console
  }
  let plugin=await activateWithSocket(context,Socket)
  t.after(()=>plugin.dispose())
  const first=channels.get('wecom')
  await sockets[0].onopen()
  answers.push('second','new','客服')
  await commands.configure()
  assert.equal(channels.size,2)
  assert.equal(channels.get('wecom'),first)
  const second=[...channels.values()].find(c=>c!==first)
  assert.match(second.name,/客服/)
  assert.match(second.id,/^[a-zA-Z0-9_-]{1,64}$/)
  await sockets[1].onopen()
  for(const [i,c] of [first,second].entries()){
    sockets[i].incoming()
    assert.equal(c.inbox.length,1)
    assert.equal(c.inbox[0].account,['first','second'][i])
    await c.send({chatId:'alice',text:c.id})
    assert.equal(sockets[i].frames.at(-1).body.markdown.content,c.id)
  }
  await assert.rejects(second.send({account:'first',chatId:'alice',text:'wrong'}))
  answers.push('second','rotated')
  await commands.configure()
  assert.equal(channels.size,2)
  assert.ok(sockets[1].closed && !sockets[0].closed)
  plugin.dispose()
  assert.equal(channels.size,0)
  plugin=await activateWithSocket(context,Socket)
  assert.ok(channels.has('wecom') && channels.has(second.id))
  choice=second.id
  answers.push('售后')
  await commands.rename()
  assert.equal(channels.get(second.id).name,'售后')
  assert.equal(channels.size,2)
  await commands.remove()
  assert.equal(channels.size,2)
  confirm=true
  await commands.remove()
  assert.deepEqual([...channels.keys()],['wecom'])
  assert.ok(!saved.includes('rotated'))
})
