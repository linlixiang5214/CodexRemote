// Real Codex, synthetic workspace and an in-memory destination. Never contacts an IM service.
import assert from 'node:assert/strict'
import { mkdtempSync, realpathSync, mkdirSync, writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { Hub } from '../dist/hub.js'
import { RPC } from '../dist/rpc.js'
const temp = realpathSync(mkdtempSync(join(tmpdir(), 'daily-check-')))
const path = join(temp, 'workspace'),
  root = join(temp, 'app')
mkdirSync(path)
const marker = 'Demo-' + randomUUID().slice(0, 8)
writeFileSync(join(path, 'progress.md'), '项目代号 ' + marker + '。今天修复登录超时，回归测试通过。')
const sent = []
const engine = new RPC('codex', root)
const hub = new Hub({
  root,
  engine,
  changed() {},
  copy() {},
  encrypt: () => 'sealed',
  decrypt: () => 'dummy',
  openTerminal() {
    throw Error('unexpected terminal')
  },
  createPlatform(im, id, secret, status) {
    return {
      async connect() {
        status('在线')
      },
      close() {},
      async broadcast(chat, text) {
        sent.push({ im, chat, text })
      }
    }
  }
})
try {
  hub.addFolder(path)
  hub.addBot('feishu', [path], {
    app: 'cli_testing',
    secret: 'test-only-fake',
    owner: { user: 'user', chat: 'me', tenant: 'test' }
  })
  const now = new Date()
  hub.reports.save(
    { im: 'feishu', time: '00:00', path, text: '请读 progress.md，包含文件中的项目代号。' },
    new Date(now.getTime() - 86400000)
  )
  const timer = setTimeout(() => engine.close(), 120000)
  timer.unref()
  await hub.reports.tick(now)
  clearTimeout(timer)
  assert.equal(hub.snapshot().reports[0].status, '已发送')
  assert.equal(hub.snapshot().rows[0].full, false)
  assert.equal(hub.error, '')
  assert.equal(sent.length, 1)
  assert.equal(sent[0].chat, 'me')
  assert.equal(sent[0].im, 'feishu')
  assert(sent[0].text.includes(marker))
  engine.releaseIdle()
  assert.equal(engine.endpoint, undefined)
  const { account } = await engine.call('account/read', { refreshToken: false })
  assert(account)
  assert(engine.endpoint)
  console.log('PASS engine idle release and restart')
  console.log('PASS real Codex read-only workspace report to simulated Feishu private chat')
} finally {
  hub.shutdown()
  await delay(800)
  rmSync(temp, { recursive: true, force: true })
}
