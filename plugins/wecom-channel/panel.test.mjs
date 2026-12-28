import test from 'node:test'
import assert from 'node:assert/strict'
import {manage} from './robots.mjs'

test('visible management button opens cards, adds and edits without exposing credentials',async t=>{
  const commands={}, prompts=[], item={show(){this.visible=true},dispose(){this.visible=false}}
  let handle, cards, html, shown=false, saved=JSON.stringify({botId:'legacy-id',secret:'hidden'})
  const plugin=await manage({
    storage:{secrets:{get:()=>saved,set:(k,v)=>{saved=v}}},
    channels:{register(){return {dispose(){}}}},
    commands:{register(id,c){commands['wecom-channel.'+id]=c.handler;return {dispose(){}}}},
    ui:{
      createStatusBarItem:()=>item,
      createPanel(options){html=options.html;return {
        show(){shown=true},postMessage(data){cards=data},
        onMessage(fn){handle=fn;return {dispose(){}}},dispose(){}
      }},
      showInputBox:()=>prompts.shift(),showNotification(){},showConfirmDialog:()=>true
    }
  },()=>({ready:true,dispose(){}}))
  t.after(()=>plugin.dispose())
  assert.ok(item.visible)
  await commands[item.command]()
  assert.ok(shown)
  await handle({type:'ready'})
  assert.match(html,/添加机器人/)
  assert.equal(cards.length,1)
  prompts.push('other-id','sensitive','售后')
  await handle({type:'add'})
  assert.equal(cards.length,2)
  assert.doesNotMatch(JSON.stringify(cards)+html,/hidden-secret|sensitive|legacy-id|other-id|"secret"/)
  const id=cards[1].id
  prompts.push('other-id')
  await handle({type:'add'})
  assert.equal(cards.length,2)
  prompts.push('新名称')
  await handle({type:'rename',id})
  assert.equal(cards[1].name,'新名称')
  prompts.push('replacement')
  await handle({type:'rotate',id})
  assert.equal(JSON.parse(saved).bots[1].secret,'replacement')
  await handle({type:'remove',id})
  assert.deepEqual(cards.map(c=>c.id),['wecom'])
})
