import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadPanel } from '../helpers/panel-render.js'

test('消息体右键将所选消息交给操作菜单，头像左键和右键均打开用户权限', () => {
  const { panelTest } = loadPanel(['MessageBody','FeedInspector','FeedMenu'])
  const message={ userId:'@a:example.net', sender:'成员', seq:1, time:Date.now(), text:'正文' }
  let view
  const inspect=next=>{view=next}
  const article=panelTest.MessageBody({ message, inspect })
  const [avatar, body] = article.children
  const event = {preventDefault(){},clientX:8,clientY:9}
  avatar.props.onClick()
  assert.equal(view.kind,'person')
  assert.equal(view.message,message)
  view=null
  avatar.props.onContextMenu(event)
  assert.equal(view.kind,'person')
  assert.equal(view.message.userId, message.userId)
  const bubble=body.children.find(c=>c?.props?.className==='feed-bubble')
  bubble.props.onContextMenu(event)
  assert.equal(view.kind,'menu')
  const menu=panelTest.FeedInspector({view,setView:inspect,epoch:'token'})
  // The browser case exercises the mounted popover and clicks its menuitems.
  assert.equal(menu.type,panelTest.FeedMenu)
  assert.equal(menu.props.view.message,message)
  assert.deepEqual([menu.props.view.x,menu.props.view.y],[8,9])
})
