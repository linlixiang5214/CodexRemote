// Real local Codex, simulated IM transports. No bot API calls.
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { Hub } from '../dist/hub.js'
import { RPC } from '../dist/rpc.js'
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'remote-check-')))
const project = join(temp, 'project'),
  root = join(temp, 'app')
mkdirSync(project)
const engine = new RPC('codex', root)
const posted = []
const bots = {}
let copy
const hub = new Hub({
  root,
  engine,
  copy: (s) => {
    copy = s
  },
  encrypt: () => 'isolated-test',
  decrypt: () => '',
  openTerminal() {},
  changed() {},
  createPlatform(im, id, secret, status) {
    const bot = {
      async connect(deliver, group) {
        bot.deliver = deliver
        bot.group = group
        status('在线')
      },
      async send(chat, text) {
        posted.push({ im, chat, text })
        return randomUUID()
      },
      async broadcast(chat, text) {
        posted.push({ im, chat, text })
      },
      close() {}
    }
    bots[im] = bot
    return bot
  }
})
const send = async (im, text) => {
  bots[im].deliver({ tenant: im, user: 'tester', chat: 'private', id: randomUUID(), text })
  await hub.slots.get(im).b.flush()
}
const done = async (im, key) => {
  const slot = hub.slots.get(im),
    end = Date.now() + 95000
  while (slot.b.busy && Date.now() < end) await delay(200)
  await slot.b.flush()
  const row = hub.snapshot().rows.find((t) => t.key === key)
  assert.equal(row.state, '已完成')
  return hub.history(key).answer
}
try {
  hub.addFolder(project)
  for (const im of ['feishu', 'wecom']) {
    await hub.perform({
      op: 'save',
      im,
      app: im === 'feishu' ? 'cli_testing' : 'aibtesting01',
      paths: [project],
      secret: 'dummy-test-value'
    })
    await hub.perform({ op: 'pair', im })
    await send(im, copy)
  }
  const word = 'Pear' + randomUUID().slice(0, 7)
  const started = await hub.perform({
    op: 'send',
    text: '记住代号 ' + word + '。只回复 OK，不调用工具。',
    key: '',
    path: project,
    target: 'feishu',
    write: false
  })
  assert.match(await done('feishu', started.key), /OK/)
  assert.equal(hub.snapshot().rows.find((t) => t.key === started.key).full, true)
  const switched = await hub.perform({ op: 'handoff', key: started.key, im: 'wecom' })
  await send('wecom', '上一条指令给出的代号是什么？只回复代号，不使用任何工具。')
  assert.ok((await done('wecom', switched.key)).includes(word))
  assert(!posted.some((x) => x.chat !== 'private' || (x.im === 'feishu' && x.text.includes(word))))
  console.log(
    'PASS desktop → simulated Feishu → real Codex fork → simulated WeCom, same context and no broadcast'
  )
} finally {
  hub.shutdown()
  await delay(800)
  rmSync(temp, { recursive: true, force: true })
}
