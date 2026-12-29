import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import {
  mkdtempSync,
  mkdirSync,
  symlinkSync,
  writeFileSync,
  readdirSync,
  readFileSync,
  statSync,
  existsSync,
  rmSync
} from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Login, readLogin, validateKey, verifyAccount } from '../dist/auth.js'
import { FeishuRegistration, parseBot, plan } from '../dist/setup.js'
import { migrate, available } from '../dist/legacy.js'
import { Hub } from '../dist/hub.js'

const dummyKey = 'sk-' + 'a'.repeat(28)
function temp(t) {
  const dir = mkdtempSync('/private/tmp/codex-remote-test-')
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}
class Fake extends EventEmitter {
  calls = []
  closed = false
  async call(m, params) {
    this.calls.push({ m, params })
    if (m === 'account/read') return { account: { type: 'chatgpt' } }
    if (m === 'account/rateLimits/read') return { rateLimits: {} }
    if (m === 'thread/start') return { thread: { id: 'T' } }
    if (m === 'turn/start') {
      this.emit('item/completed', {
        threadId: 'T',
        item: { type: 'agentMessage', text: JSON.stringify({ route: 'scan' }) }
      })
      this.emit('turn/completed', { threadId: 'T', turn: { status: 'completed' } })
      return { turn: { id: 'A' } }
    }
    throw Error()
  }
  close() {
    this.closed = true
  }
}
test('auth import whitelists supported login fields and rejects unsafe files', (t) => {
  const dir = temp(t),
    path = join(dir, 'auth.json')
  writeFileSync(path, JSON.stringify({ OPENAI_API_KEY: dummyKey, api_base: 'example.invalid', extra: 1 }))
  assert.deepEqual(readLogin(path), { OPENAI_API_KEY: dummyKey })
  symlinkSync(path, join(dir, 'link'))
  assert.throws(() => readLogin(join(dir, 'link')), /登录文件无效/)
  for (const body of [
    '{}',
    '[]',
    '{',
    JSON.stringify({ tokens: { access_token: dummyKey } }),
    'x'.repeat(530000)
  ]) {
    writeFileSync(path, body)
    assert.throws(() => readLogin(path), /登录文件无效/)
  }
})
test('private login is atomic, survives restart and preserves the source', async (t) => {
  const dir = temp(t),
    source = join(dir, 'copy.json')
  const data = {
    tokens: {
      id_token: 'test'.repeat(6),
      access_token: 'abc'.repeat(8),
      refresh_token: 'xyz'.repeat(9),
      account_id: 'id'
    }
  }
  writeFileSync(source, JSON.stringify(data))
  const login = new Login(dir, () => new Fake()),
    local = login.path
  const perform = (data, before = () => {}) => login.change(data, () => Promise.reject(), before)
  assert.equal(await perform({ kind: 'file', path: source }), 'ChatGPT')
  const file = join(login.path, 'auth.json')
  assert.equal(statSync(file).mode & 0o777, 0o600)
  assert.equal(statSync(login.path).mode & 0o777, 0o700)
  assert.equal(new Login(dir, () => new Fake()).path, login.path)
  await assert.rejects(
    perform({ kind: 'file', path: source }, () => {
      throw Error('busy')
    }),
    /busy/
  )
  await assert.rejects(perform({ kind: 'key', key: 'bad' }), /Key/)
  assert.equal(readdirSync(join(dir, 'profiles')).length, 1)
  assert.equal(file, join(login.path, 'auth.json'))
  assert.equal(await perform({ kind: 'local' }), 'ChatGPT')
  assert.equal(existsSync(file), false)
  assert.equal(login.path, local)
  assert.equal(readFileSync(source, 'utf8'), JSON.stringify(data))
})
test('invalid, restricted or offline API keys cannot replace a login or leak in errors', async () => {
  await validateKey(dummyKey, async (url, init) => {
    assert.equal(url, 'https://api.openai.com/v1/models')
    assert.equal(init.redirect, 'error')
    assert.equal(init.headers.Authorization, 'Bearer ' + dummyKey)
    return new Response(null, { status: 200 })
  })
  for (const status of [401, 403, 429, 500, 0]) {
    await assert.rejects(
      validateKey(dummyKey, async () => {
        if (!status) throw Error(dummyKey)
        return new Response(null, { status })
      }),
      (e) => !e.message.includes(dummyKey)
    )
  }
})
test('missing accounts and failed online checks never count as signed in', async () => {
  await assert.rejects(verifyAccount({ call: async () => ({ account: null }) }))
  await assert.rejects(verifyAccount({ call: async () => ({ account: { type: 'chatgpt' } }) }))
  await assert.rejects(verifyAccount({ call: async () => ({ account: { type: 'apiKey' }, data: [] }) }))
})
test('browser login rejects foreign URLs, removes unverified state', async (t) => {
  const dir = temp(t),
    login = new Login(dir, () => ({
      call: async () => ({ authUrl: 'https://auth.openai.com.example.invalid/', loginId: '1' }),
      close() {}
    }))
  let opened = false
  await assert.rejects(
    login.change(
      { kind: 'browser' },
      async () => {
        opened = true
      },
      () => {}
    ),
    /地址无效/
  )
  assert.equal(opened, false)
  assert.deepEqual(readdirSync(join(dir, 'profiles')), [])
})
test('one-paste parser accepts labels, spaces, JSON and prevents mixed or webhook credentials', () => {
  const app = 'aib123456789',
    secret = 'example-123456789'
  for (const raw of [
    'Bot ID： ' + app + '\nSecret: ' + secret,
    JSON.stringify({ bot_id: app, secret }),
    app + ' ' + secret
  ]) {
    assert.deepEqual(parseBot('wecom', raw), { app, secret })
  }
  assert.equal(parseBot('feishu', 'cli_123456 ' + secret).secret, secret)
  for (const raw of [
    app + ' https://example.invalid',
    app + ' ' + secret + ' ' + secret,
    app + ' cli_123456 ' + secret,
    secret,
    app + ' ' + app
  ]) {
    assert.throws(() => parseBot('wecom', raw))
  }
})
test('assistant uses a private ephemeral turn and refuses wrong-platform output', async (t) => {
  const dir = temp(t),
    r = new Fake()
  assert.deepEqual(await plan(r, dir, 'feishu', false), { assisted: true, route: 'scan' })
  assert.equal(r.calls[0].params.ephemeral, true)
  assert.equal(r.calls[0].params.sandbox, 'read-only')
  assert.equal(r.calls[1].params.sandboxPolicy.networkAccess, false)
  assert.equal(r.closed, true)
  assert.deepEqual(await plan(new Fake(), dir, 'wecom', false), { assisted: false, route: 'paste' })
})
function device(events = [], url = 'https://open.feishu.cn/page/cli?user_code=EXAMPLE') {
  let now = 0
  let responses = [
    { supported_auth_methods: ['client_secret'] },
    { verification_uri_complete: url, interval: 5, device_code: 'test-device-token', expires_in: 50 },
    ...events
  ]
  const flow = new FeishuRegistration(
    async (addr, init) => {
      assert.equal(addr, 'https://accounts.feishu.cn/oauth/v1/app/registration')
      assert.equal(init.redirect, 'error')
      return Response.json(responses.shift())
    },
    () => now
  )
  return { flow, tick: (ms) => (now += ms) }
}
test('QR polling honors pending, slowdown and single-use results', async () => {
  const { flow, tick } = device([
    { error: 'authorization_pending' },
    { error: 'slow_down' },
    { client_id: 'cli_123456', client_secret: 'example-123456789' }
  ])
  const qr = await flow.begin()
  assert.match(qr.image, /^data:image\/png/)
  assert.equal(JSON.stringify(qr).includes('test-device-token'), false)
  assert.equal((await flow.poll()).wait, 5000)
  tick(5000)
  assert.equal((await flow.poll()).wait, 5000)
  tick(5000)
  assert.equal((await flow.poll()).wait, 10000)
  tick(10000)
  assert.equal((await flow.poll()).app, 'cli_123456')
  await assert.rejects(flow.poll())
})
test('QR flow rejects foreign host, denial, expiry and cancelled authorization', async () => {
  await assert.rejects(device([], 'https://open.feishu.cn.example.invalid/').flow.begin(), /授权地址/)
  for (const action of ['cancel', 'expire', 'deny']) {
    const { flow, tick } = device([{ error: 'access_denied' }])
    await flow.begin()
    tick(action === 'expire' ? 51000 : 6000)
    if (action === 'cancel') flow.cancel()
    await assert.rejects(flow.poll())
  }
})
test('legacy migration uses each exact Keychain account and only the prior private owner', async (t) => {
  const dir = temp(t)
  for (const f of ['FeishuCodexRemote', 'WeComCodex']) mkdirSync(join(dir, f))
  const fs = 'cli_123456',
    wc = 'aib12345678'
  writeFileSync(
    join(dir, 'FeishuCodexRemote/settings.json'),
    JSON.stringify({ app: fs, projects: ['/test'], fullAccess: true })
  )
  writeFileSync(
    join(dir, 'WeComCodex/state.json'),
    JSON.stringify({ bot: wc, folder: '/test', owner: 'userid' })
  )
  const db = new DatabaseSync(join(dir, 'FeishuCodexRemote', fs + '.sqlite'))
  db.exec('CREATE TABLE meta(k TEXT PRIMARY KEY,v TEXT)')
  db.prepare("INSERT INTO meta VALUES('owner',?)").run(
    JSON.stringify({ user: 'A', chat: 'B', tenant: 'C', extra: 'ignored' })
  )
  db.close()
  assert.deepEqual(available(dir), ['feishu', 'wecom'])
  const lookup = async (service, app) => {
    assert.equal(service, app === fs ? 'local.feishu.codex.remote.secret.v1.5.0.9' : 'local.wecom.codex.bot')
    return 'synthetic-key'
  }
  assert.deepEqual((await migrate(dir, 'wecom', lookup)).owner, { user: 'userid', chat: 'userid', tenant: wc })
  assert.deepEqual((await migrate(dir, 'feishu', lookup)).owner, { user: 'A', chat: 'B', tenant: 'C' })
})
test('migrated bots require login, default to full control and respect an explicit opt-out', async (t) => {
  const dir = temp(t),
    project = join(dir, 'project'),
    opened = []
  mkdirSync(project)
  const host = {
    root: join(dir, 'private'),
    engine: new Fake(),
    requireLogin: true,
    changed() {},
    encrypt: () => 'sealed',
    decrypt: () => 'dummy',
    createPlatform(im, id, secret, status) {
      return {
        async connect() {
          opened.push(im)
          status('在线')
        },
        close() {}
      }
    }
  }
  let h = new Hub(host)
  h.addFolder(project)
  const c = {
    app: 'cli_123456',
    secret: 'personal-secret-456',
    owner: { user: 'A', chat: 'B', tenant: 'C' },
    full: false
  }
  assert.throws(() => h.addBot('feishu', [project], c), /登录/)
  h.setLogin('已登录')
  h.addBot('feishu', [project], c)
  assert.equal(h.snapshot().channels[0].full, true)
  assert.equal(h.snapshot().channels[0].paired, true)
  assert.equal(JSON.stringify(h.snapshot()).includes(c.secret), false)
  assert.throws(() => h.addBot('feishu', [project], c))
  h.shutdown()
  h = new Hub(host)
  assert.equal(h.snapshot().channels[0].status, '等待登录')
  await assert.rejects(h.perform({ op: 'reconnect', im: 'feishu' }), /登录/)
  assert.deepEqual(opened, ['feishu'])
  h.setLogin('已登录')
  assert.deepEqual(opened, ['feishu', 'feishu'])
  assert.equal(h.snapshot().channels[0].full, true)
  h.addBot('wecom', [project], { ...c, app: 'aib12345678' }, false)
  assert.equal(h.snapshot().channels[1].full, false)
  h.shutdown()
  h = new Hub(host)
  assert.deepEqual(
    h.snapshot().channels.map((c) => c.full),
    [true, false]
  )
  h.shutdown()
})
