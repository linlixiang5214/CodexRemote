import { RPC } from '../dist/rpc.js'
import { Store } from '../dist/store.js'
import { Bridge } from '../dist/bridge.js'
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
const dir = realpathSync(mkdtempSync(join(tmpdir(), 'codex-local-test-')))
const s = new Store(':memory:')
let n = 0,
  outputs = [],
  buttons = []
const mock = {
  send: async (chat, text, b) => {
    outputs.push(text)
    if (b) buttons = b
    console.log('delivery', text.split('\n')[0].slice(0, 45))
    return 'output-' + ++n
  }
}
let rpc, bridge
function init() {
  rpc = new RPC('codex', dir)
  rpc.on('turn/completed', (p) => {
    if (p.turn.error)
      console.log(
        'turn error type',
        typeof p.turn.error.codexErrorInfo === 'string' ? p.turn.error.codexErrorInfo : 'other'
      )
  })
  bridge = new Bridge(s, rpc, mock, [dir], dir + '-state', 'bind-local', () => {})
}
async function send(text) {
  await bridge.receive({ user: 'local', chat: 'test', tenant: 'test', id: String(++n), text })
  await bridge.flush()
}
async function done() {
  const deadline = Date.now() + 110000
  while (bridge.active.size && Date.now() < deadline) await delay(200)
  await bridge.flush()
  assert.equal(bridge.active.size, 0)
}
try {
  init()
  await send('/bind bind-local')
  await send('/new 1 这是一项测试。请记住代号 Maple73，只回复 READY，不要调用工具。')
  await done()
  assert.ok(outputs.at(-1).includes('READY'), 'first response')
  rpc.close()
  await delay(700)
  init()
  await send('只回复刚才记录的英文代号，不要调用工具。')
  await done()
  assert.ok(outputs.at(-1).includes('Maple73'), 'resume')
  await send(
    '/write 1 用户已批准本轮写入。请在当前临时测试目录用 apply_patch 新建 proof.txt，内容为 OK，勿更改其他文件，只回复 DONE。'
  )
  await send(buttons[0].cmd)
  await done()
  assert.equal(readFileSync(join(dir, 'proof.txt'), 'utf8').trim(), 'OK')
  await send('/fork 1')
  assert.equal(s.current(), 2)
  await send('请执行一次 sleep 10，然后回复完成。')
  await send('/stop 2')
  await done()
  assert.equal(s.task(2).state, '已停止')
  console.log('PASS live: start, resume, write, fork, interrupt')
} finally {
  rpc.close()
  await delay(800)
  s.close()
}
