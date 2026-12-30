import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { mkdtempSync, realpathSync, mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { Hub } from '../dist/hub.js'
import { WeCom, decode, clipped } from '../dist/wecom.js'
import { parseGroup, parseEvent } from '../dist/feishu.js'
import { publicText } from '../dist/team.js'

class Fake extends EventEmitter {
  calls = []
  index = 0
  close() {}
  async call(method, p) {
    this.calls.push({ method, p })
    if (method.startsWith('thread/'))
      return {
        thread: { id: p.threadId && method === 'thread/resume' ? p.threadId : 't' + ++this.index },
        cwd: p.cwd,
        sandbox: { type: p.sandbox === 'danger-full-access' ? 'dangerFullAccess' : 'readOnly' },
        approvalPolicy: 'never'
      }
    if (method === 'turn/start') return { turn: { id: 'n' + ++this.index } }
    return {}
  }
  finish(active, text = 'ready') {
    this.emit('item/completed', {
      threadId: active.t.thread,
      turnId: active.turn,
      item: { type: 'agentMessage', text }
    })
    this.emit('turn/completed', { threadId: active.t.thread, turn: { id: active.turn, status: 'completed' } })
  }
}
async function fixture(t, defaults = false) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'remote-hub-'))),
    project = join(root, 'demo')
  mkdirSync(project)
  const engine = new Fake(),
    sent = [],
    bots = {},
    config = {}
  let paste = '',
    seq = 0
  const host = {
    root: join(root, 'private'),
    engine,
    copy: (s) => {
      paste = s
    },
    encrypt: (s) => 'sealed',
    decrypt: (s) => 'dummy',
    openTerminal() {},
    changed() {},
    createPlatform(im, id, secret, status) {
      const bot = {
        plain: im === 'wecom',
        async connect(receive, group) {
          this.receive = receive
          this.group = group
          status('在线')
        },
        close() {},
        async send(chat, text) {
          sent.push({ im, chat, text })
          return 'out' + ++seq
        },
        async broadcast(chat, text) {
          sent.push({ im, chat, text })
        }
      }
      bots[im] = bot
      return bot
    }
  }
  const hub = new Hub(host)
  hub.addFolder(project)
  const event = (im, text, chat = 'user', user = 'user') => ({
    id: 'in' + ++seq,
    tenant: im,
    user,
    chat,
    text
  })
  const privateMsg = async (im, text) => {
    bots[im].receive(event(im, text))
    await hub.slots.get(im).b.flush()
  }
  for (const im of ['feishu', 'wecom']) {
    config[im] = {
      op: 'save',
      im,
      app: im === 'feishu' ? 'cli_123456' : 'aib12345678',
      secret: 'test-dummy-only',
      paths: [project],
      ...(defaults ? {} : { full: false })
    }
    await hub.perform(config[im])
    await hub.perform({ op: 'pair', im })
    await privateMsg(im, paste)
  }
  const group = async (msg, room = 'chat', person = 'user') =>
    bots.feishu.group(event('feishu', msg, room, person))
  const bind = async (name = '项目群', room = 'chat') => {
    await hub.perform({ op: 'invite', im: 'feishu', name })
    const reply = await group(paste, room)
    assert.match(reply, /尾号/)
    await hub.perform({ op: 'confirmRoom', im: 'feishu' })
    return hub.snapshot().rooms.find((r) => r.name === name).id
  }
  t.after(() => {
    if (hub.slots.get('desktop').db.db.isOpen) hub.shutdown()
    rmSync(root, { recursive: true, force: true })
  })
  return {
    hub,
    engine,
    project,
    privateMsg,
    group,
    event,
    sent,
    bind,
    bots,
    config,
    host,
    paste: () => paste
  }
}
test('two private channels can run in parallel, identity, histories and message ids stay separate', async (t) => {
  const { hub, engine, sent, privateMsg } = await fixture(t)
  await Promise.all([privateMsg('wecom', '企微内容'), privateMsg('feishu', '飞书内容')])
  const fs = hub.slots.get('feishu').b,
    wc = hub.slots.get('wecom').b
  engine.finish(fs.active.get(1), '仅飞书')
  engine.finish(wc.active.get(1), '仅企微')
  await Promise.all([fs.flush(), wc.flush()])
  assert(
    !sent.some(
      (s) =>
        (s.im === 'feishu' && s.text.includes('仅企微')) || (s.im === 'wecom' && s.text.includes('仅飞书'))
    )
  )
  const snapshot = hub.snapshot()
  assert.equal(snapshot.rows.length, 2)
  assert.equal(new Set(snapshot.rows.map((t) => t.key)).size, 2)
  assert(!JSON.stringify(snapshot).includes('test-dummy-only'))
  for (const row of snapshot.rows) assert.equal(hub.history(row.key).history.length, 2)
  await privateMsg('wecom', '结果 1')
  assert.match(sent.at(-1).text, /仅企微/)
  assert.equal(hub.pool.size, 0)
})
test('desktop approval, unified cross-channel writes and interruption', async (t) => {
  const { hub, engine, project, privateMsg, sent } = await fixture(t)
  const r = await hub.perform({ op: 'send', text: 'write', path: project, key: '', write: true })
  assert.equal(hub.pool.size, 1)
  await privateMsg('wecom', '试图同时运行')
  assert.match(sent.at(-1).text, /独占/)
  assert.equal(engine.calls.filter((x) => x.method === 'turn/start').length, 1)
  await hub.perform({ op: 'stop', key: r.key })
  assert.equal(engine.calls.at(-1).method, 'turn/interrupt')
  engine.emit('disconnected', {})
  assert.equal(hub.pool.size, 0)
  assert.equal(hub.snapshot().rows.find((v) => v.key === r.key).state, '中断')
})
test('desktop can continue an IM conversation and hand off a fork to the other paired channel', async (t) => {
  const { hub, engine, project, privateMsg, sent } = await fixture(t)
  await privateMsg('feishu', '私人初始请求')
  const start = hub.snapshot().rows[0]
  const from = hub.slots.get('feishu').b
  await assert.rejects(hub.perform({ op: 'handoff', im: 'wecom', key: start.key }))
  engine.finish(from.active.get(1))
  await hub.perform({ op: 'send', path: project, key: start.key, text: '桌面续聊', write: false })
  engine.finish(from.active.get(1), '续聊结果')
  const { key } = await hub.perform({ op: 'handoff', im: 'wecom', key: start.key })
  assert.notEqual(key, start.key)
  assert.equal(hub.history(key).answer, '续聊结果')
  assert.equal(engine.calls.at(-1).method, 'thread/fork')
  assert.equal(sent.at(-1).im, 'wecom')
  assert(!sent.at(-1).text.includes('续聊结果'))
  await privateMsg('wecom', '接着说')
  assert.notEqual(hub.slots.get('wecom').b.active.get(1).t.thread, from.db.task(1).thread)
  engine.finish(hub.slots.get('wecom').b.active.get(1))
})
test('team pairing needs owner and confirmation, groups never start Codex, only explicit drafts are delivered', async (t) => {
  const { hub, engine, group, project, sent, bots, paste, event } = await fixture(t)
  await hub.perform({ op: 'invite', im: 'feishu', name: '内部' })
  assert.equal(await group(paste(), 'chat', 'other'), undefined)
  assert.equal(await group('提交 需求'), undefined)
  await group(paste())
  assert.equal(await group('提交 需求'), undefined)
  await hub.perform({ op: 'confirmRoom', im: 'feishu' })
  const room = hub.snapshot().rooms[0].id
  for (const text of ['/write 1 描述', '/new 1 处理', '/terminal 1', '任务内容'])
    assert.equal(await group(text), undefined)
  const msg = event('feishu', '提交 /write 1 运行', 'chat', 'teammate')
  assert.match(await bots.feishu.group(msg), /#1/)
  assert.equal(await bots.feishu.group(msg), undefined)
  assert.equal(engine.calls.length, 0)
  assert.equal(await group('进度 1', 'wrong'), undefined)
  const r = await hub.perform({
    op: 'send',
    path: project,
    key: '',
    ticket: 1,
    room,
    write: false,
    text: '本人核对后的内容'
  })
  assert.equal(engine.calls.at(-1).p.sandboxPolicy.type, 'readOnly')
  await assert.rejects(
    hub.perform({ op: 'send', path: project, key: '', ticket: 1, room, write: false, text: '重复' })
  )
  engine.finish(hub.slots.get('desktop').b.active.get(1), '内部结果及路径')
  assert.match(await group('进度 1'), /待确认/)
  assert(!sent.some((m) => m.chat === 'chat'))
  await hub.perform({ op: 'publish', key: r.key, ticket: 1, room, text: '已验证，稍后发版。' })
  assert.deepEqual(sent.at(-1), { im: 'feishu', chat: 'chat', text: '进展 #1\n已验证，稍后发版。' })
  assert(!JSON.stringify(hub.snapshot().tickets).includes('内部结果'))
  await group('反馈 1 请核对', 'chat', 'other')
  assert.equal(hub.snapshot().tickets[0].posts.length, 3)
  assert.equal(engine.calls.filter((e) => e.method === 'turn/start').length, 1)
  await hub.perform({ op: 'removeRoom', room })
  assert.equal(await group('看板'), undefined)
})
test('no cross-room ticket access; disconnected accounts do not consume callbacks or permit sends', async (t) => {
  const { bind, group, hub, bots, engine, event } = await fixture(t)
  const r1 = await bind()
  await bind('另一个群', 'chat2')
  await group('提交 私密 A')
  assert.doesNotMatch(await group('看板', 'chat2'), /私密/)
  assert.match(await group('反馈 1 注入', 'chat2'), /没有/)
  const old = bots.feishu
  await hub.perform({ op: 'disconnect', im: 'feishu' })
  old.receive(event('feishu', 'stop'))
  await assert.rejects(hub.perform({ op: 'publish', room: r1, key: '', ticket: 1, text: 'x' }))
  assert.equal(engine.calls.length, 0)
  await hub.perform({ op: 'forget', im: 'feishu' })
  assert.equal(hub.snapshot().rooms.length, 0)
})
test('incoming group events are mutually exclusive with private, check bot, age and content', () => {
  const data = {
    app_id: 'app',
    tenant_key: 't',
    sender: { sender_type: 'user', sender_id: { open_id: 'u' } },
    message: {
      message_id: 'm',
      chat_type: 'group',
      chat_id: 'room',
      message_type: 'text',
      create_time: String(Date.now()),
      mentions: [{ key: '@_user_1' }],
      content: JSON.stringify({ text: '@_user_1 提交 需求' })
    }
  }
  assert.equal(parseGroup(data, 'app').text, '提交 需求')
  assert.equal(parseEvent(data, 'app'), undefined)
  assert.equal(parseGroup(data, 'x'), undefined)
  const f = {
    cmd: 'aibot_msg_callback',
    headers: { req_id: 'r' },
    body: {
      msgid: 'm',
      chattype: 'group',
      chatid: 'team',
      aibotid: 'bot',
      from: { userid: 'u' },
      msgtype: 'text',
      text: { content: '@Bot 提交 test' }
    }
  }
  assert.equal(decode(f, 'bot').event.text, '提交 test')
  assert.equal(decode(f, 'wrong'), undefined)
  assert.equal(decode({ ...f, body: { ...f.body, create_time: Date.now() - 400000 } }, 'bot'), undefined)
  assert.equal(decode({ ...f, body: { ...f.body, chatid: null } }, 'bot'), undefined)
  assert(Buffer.byteLength(clipped('中'.repeat(4000))) < 1850)
  assert.throws(() => publicText('中'.repeat(4000)))
  assert.doesNotMatch(publicText('bot_secret=abcdefghijk /Users/hidden/a'), /hidden|abcdefghijk/)
})
test('WeCom interleaved streams always acknowledge original req_id and end on the same stream', async () => {
  class Client extends EventEmitter {
    sent = []
    connect() {}
    disconnect() {}
    async replyStream(r, id, text, done) {
      this.sent.push({ req: r.headers.req_id, id, text, done })
    }
  }
  const client = new Client(),
    bot = new WeCom('wx', 'fake', () => {}, client)
  const tasks = []
  await bot.connect((e) => {
    tasks.push(
      (async () => {
        await new Promise((r) => setTimeout(r, e.id === 'a' ? 15 : 2))
        const id = await bot.send(e.chat, 'dir\n' + e.text, [], { kind: 'task', state: '运行中' })
        await bot.patch(id, 'dir\ndone', [], { kind: 'task', state: '已完成' })
      })()
    )
  })
  for (const msgid of ['a', 'b'])
    client.emit('message.text', {
      cmd: 'aibot_msg_callback',
      headers: { req_id: msgid },
      body: {
        msgid,
        aibotid: 'wx',
        chattype: 'single',
        from: { userid: 'u' },
        msgtype: 'text',
        text: { content: msgid }
      }
    })
  await Promise.all(tasks)
  for (const n of ['a', 'b']) {
    const pair = client.sent.filter((s) => s.req === n)
    assert.equal(pair.length, 2)
    assert.equal(pair[0].text, n)
    assert.equal(pair[0].id, pair[1].id)
    assert.equal(pair[1].done, true)
  }
  bot.close()
})
test('legacy import is opt-in and only exposes bot id and selected paths', async (t) => {
  const { legacy } = await import('../dist/legacy.js')
  const { writeFileSync } = await import('node:fs')
  const root = mkdtempSync(join(tmpdir(), 'local-legacy-'))
  t.after(() => rmSync(root, { force: true, recursive: true }))
  for (const dir of ['WeComCodex', 'FeishuCodexRemote']) mkdirSync(join(root, dir))
  writeFileSync(
    join(root, 'WeComCodex/state.json'),
    JSON.stringify({ bot: 'aib12345678', folder: '/Folder', owner: 'x', allowWrite: true })
  )
  writeFileSync(
    join(root, 'FeishuCodexRemote/settings.json'),
    JSON.stringify({ app: 'cli_123456', projects: ['/Folder'], fullAccess: true })
  )
  assert.deepEqual(legacy(root, 'wecom'), { app: 'aib12345678', paths: ['/Folder'] })
  assert.deepEqual(legacy(root, 'feishu'), { app: 'cli_123456', paths: ['/Folder'] })
})
test('voice payload cannot become a command or a team ticket', () => {
  const f = {
    cmd: 'aibot_msg_callback',
    headers: { req_id: 'r' },
    body: {
      msgid: 'v',
      chattype: 'single',
      chatid: 'team',
      aibotid: 'bot',
      from: { userid: 'u' },
      msgtype: 'voice',
      voice: { content: '/allow example' }
    }
  }
  assert.equal(decode(f, 'bot').event.text, '')
  assert.equal(decode(f, 'bot').event.voice.key, '/allow example')
  f.body.chattype = 'group'
  assert.equal(decode(f, 'bot'), undefined)
})
test('desktop can send a new task directly into only the chosen private IM', async (t) => {
  const { hub, engine, project, sent } = await fixture(t)
  const { key } = await hub.perform({
    op: 'send',
    path: project,
    key: '',
    target: 'wecom',
    text: 'mobile',
    write: false
  })
  const wc = hub.slots.get('wecom').b
  engine.finish(wc.active.get(1), 'mobile response')
  await wc.flush()
  assert.equal(hub.history(key).history[0].source, 'desktop')
  assert.equal(sent.at(-1).im, 'wecom')
  assert.equal(hub.slots.get('feishu').db.list().length, 0)
})

test('personal desktop, Feishu and WeCom default to full access without another write approval', async (t) => {
  const { hub, engine, project, privateMsg } = await fixture(t, true)
  assert.ok(hub.snapshot().channels.every((c) => c.full && c.paired))
  for (const origin of ['desktop', 'feishu', 'wecom']) {
    if (origin === 'desktop')
      await hub.perform({ op: 'send', text: 'first', path: project, key: '', write: false })
    else await privateMsg(origin, 'first')
    const thread = engine.calls.filter((c) => c.method === 'thread/start').at(-1)
    assert.equal(thread.p.sandbox, 'danger-full-access')
    const turn = engine.calls.at(-1)
    assert.equal(turn.method, 'turn/start')
    assert.deepEqual(turn.p.sandboxPolicy, { type: 'dangerFullAccess' })
    assert.equal(turn.p.approvalPolicy, 'never')
    assert.equal(hub.snapshot().rows.find((r) => r.from === origin).full, true)
    engine.finish(hub.slots.get(origin).b.active.get(1))
  }
  const row = hub.snapshot().rows.find((r) => r.from === 'desktop')
  const copy = await hub.perform({ op: 'handoff', key: row.key, im: 'wecom' })
  assert.equal(engine.calls.at(-1).p.sandbox, 'danger-full-access')
  assert.equal(hub.snapshot().rows.find((v) => v.key === copy.key).full, true)
})
test('desktop retains its per-thread permissions on resume and rejects handoff across access modes', async (t) => {
  const { hub, engine, project } = await fixture(t, true)
  const request = { op: 'send', path: project, key: '', text: 'start', write: false }
  const limited = await hub.perform({ ...request, full: false })
  assert.equal(engine.calls.at(-1).p.sandboxPolicy.type, 'readOnly')
  const b = hub.slots.get('desktop').b
  engine.finish(b.active.get(1))
  await assert.rejects(hub.perform({ op: 'handoff', im: 'feishu', key: limited.key }), /权限模式/)
  const full = await hub.perform(request)
  engine.finish(b.active.get(2))
  for (const [id, key, policy] of [
    [1, limited.key, 'readOnly'],
    [2, full.key, 'dangerFullAccess']
  ]) {
    engine.emit('disconnected', {})
    await hub.perform({ ...request, key })
    assert.equal(engine.calls.at(-1).p.sandboxPolicy.type, policy)
    assert.equal(
      engine.calls.filter((c) => c.method === 'thread/resume').at(-1).p.sandbox,
      id === 1 ? 'read-only' : 'danger-full-access'
    )
    engine.finish(b.active.get(id))
  }
  await hub.perform({ ...request, key: limited.key, write: true })
  assert.equal(engine.calls.at(-1).p.sandboxPolicy.type, 'workspaceWrite')
  engine.finish(b.active.get(1))
  await hub.perform({ ...request, key: limited.key })
  assert.equal(engine.calls.at(-1).p.sandboxPolicy.type, 'readOnly')
  engine.finish(b.active.get(1))
})
test('team requests and follow-ups remain read-only with both private channels fully enabled', async (t) => {
  const { hub, engine, project, group, bind } = await fixture(t, true)
  const room = await bind('test')
  await group('提交 修改项目')
  const a = { op: 'send', room, ticket: 1, path: project, key: '', text: 'review', write: false }
  await assert.rejects(hub.perform({ ...a, full: true }), /只读/)
  await assert.rejects(hub.perform({ ...a, write: true }), /只读/)
  assert.equal(engine.calls.length, 0)
  const { key } = await hub.perform(a)
  assert.equal(hub.snapshot().rows[0].team, true)
  assert.equal(hub.snapshot().rows[0].full, false)
  assert.equal(engine.calls.find((c) => c.method === 'thread/start').p.sandbox, 'read-only')
  assert.equal(engine.calls.at(-1).p.sandboxPolicy.type, 'readOnly')
  const b = hub.slots.get('desktop').b
  engine.finish(b.active.get(1))
  engine.emit('disconnected', {})
  await assert.rejects(hub.perform({ op: 'send', path: project, key, text: 'change', write: true }), /只读/)
  await hub.perform({ op: 'send', path: project, key, text: 'review', write: false })
  assert.equal(engine.calls.at(-1).p.sandboxPolicy.type, 'readOnly')
  engine.finish(b.active.get(1))
})

const atHour = (h, day = 9) => new Date(2031, 5, day, h, 0)
const daily = (path) => ({ path, time: '18:00', text: '检查今天的修改和测试', im: 'feishu' })
async function beginReport(hub, time = atHour(18)) {
  const done = hub.reports.tick(time)
  const b = hub.slots.get('desktop').b
  await b.flush()
  const active = Array.from(b.active.values())[0]
  assert(active)
  return { done, active }
}
test('scheduled read-only report uses the configured workspace, final answer and private owner once per day', async (t) => {
  const { hub, project, engine, sent } = await fixture(t, true)
  sent.length = 0
  await hub.perform({ op: 'saveReport', draft: daily(project) })
  await hub.reports.tick(atHour(17))
  assert.equal(hub.pool.size, 0)
  const { done, active } = await beginReport(hub)
  await hub.reports.tick(atHour(19))
  assert.equal(hub.pool.size, 1)
  assert.equal(hub.snapshot().reports[0].status, '生成中')
  assert.equal(hub.snapshot().rows[0].full, false)
  const call = engine.calls.find((c) => c.method === 'turn/start').p
  assert.equal(call.cwd, project)
  assert.deepEqual(call.sandboxPolicy, { type: 'readOnly', networkAccess: false })
  assert.match(call.input[0].text, /2031-06-09/)
  assert.match(call.input[0].text, /检查今天的修改和测试/)
  await assert.rejects(
    hub.perform({
      op: 'send',
      key: 'desktop:' + active.t.id,
      path: project,
      text: '改发其他信息',
      write: false
    }),
    /汇报/
  )
  engine.finish(active, '测试完成。token=private123 /Users/alice/file')
  await done
  assert.equal(sent.length, 1)
  assert.equal(sent[0].im, 'feishu')
  assert.equal(sent[0].chat, 'user')
  assert.match(sent[0].text, /每日汇报.*demo.*2031-06-09/)
  assert.match(sent[0].text, /测试完成/)
  assert.doesNotMatch(sent[0].text, /private123|alice/)
  assert.equal(hub.snapshot().reports[0].status, '已发送')
  await hub.reports.tick(atHour(22))
  assert.equal(hub.pool.size, 0)
  const next = await beginReport(hub, atHour(21, 10))
  engine.finish(next.active, '明日计划')
  await next.done
  assert.equal(sent.length, 2)
})
test('offline or conflicting reports wait, and failed delivery is never replayed after restart', async (t) => {
  const { hub, project, engine, bots, host } = await fixture(t)
  let attempts = 0
  hub.reports.save({ ...daily(project), im: 'wecom' }, atHour(17))
  await hub.perform({ op: 'disconnect', im: 'wecom' })
  await hub.reports.tick(atHour(18))
  assert.match(hub.snapshot().reports[0].status, /等待机器人/)
  await hub.perform({ op: 'reconnect', im: 'wecom' })
  bots.wecom.broadcast = async () => {
    attempts++
    throw Error()
  }
  hub.pool.take('writer', project, true)
  await hub.reports.tick(atHour(19))
  assert.match(hub.snapshot().reports[0].status, /空闲/)
  hub.pool.release('writer')
  const { active, done } = await beginReport(hub, atHour(20))
  engine.finish(active)
  await done
  assert.equal(attempts, 1)
  assert.match(hub.snapshot().reports[0].status, /未确认/)
  await hub.perform({ op: 'showTerminal', value: true })
  hub.shutdown()
  const restarted = new Hub(host)
  try {
    assert.equal(restarted.snapshot().showTerminal, true)
    await restarted.reports.tick(atHour(23))
    assert.equal(restarted.snapshot().rows.length, 1)
    assert.equal(restarted.pool.size, 0)
  } finally {
    restarted.shutdown()
  }
})
test('invalid schedules, unpaired bots, stale projects and unapproved destinations are rejected', async (t) => {
  const { hub, project, host } = await fixture(t)
  const other = join(project, 'nested')
  mkdirSync(other)
  hub.addFolder(other)
  for (const change of [
    { text: ' ' },
    { text: 'A'.repeat(2001) },
    { time: '24:00' },
    { time: '8:30' },
    { im: 'desktop' },
    { path: other },
    { path: host.root }
  ])
    await assert.rejects(hub.perform({ op: 'saveReport', draft: { ...daily(project), ...change } }))
  await hub.perform({ op: 'forget', im: 'feishu' })
  await assert.rejects(hub.perform({ op: 'saveReport', draft: daily(project) }))
  assert.equal(hub.snapshot().reports.length, 0)
})
test('pausing, editing, deleting or replacing a bot during generation prevents delivery', async (t) => {
  const { hub, project, engine, sent, config } = await fixture(t)
  sent.length = 0
  let day = 9
  for (const op of ['toggleReport', 'saveReport', 'removeReport', 'save']) {
    const time = atHour(18, day++)
    if (!hub.snapshot().reports.length) hub.reports.save(daily(project), atHour(12))
    const id = hub.snapshot().reports[0].id
    if (!hub.snapshot().reports[0].enabled) hub.reports.toggle(id, true, atHour(12))
    const { active, done } = await beginReport(hub, time)
    if (op === 'save') await hub.perform({ ...config.feishu, app: 'cli_654321' })
    else if (op === 'saveReport') await hub.perform({ op, draft: { ...daily(project), id } })
    else await hub.perform({ op, id, value: false })
    engine.finish(active)
    await done
    assert.equal(sent.length, 0)
  }
  assert.equal(hub.snapshot().reports[0].enabled, false)
  assert.match(hub.snapshot().reports[0].status, /授权/)
})
test('a late save starts tomorrow, interrupted or empty runs send nothing', async (t) => {
  const { hub, project, engine, sent } = await fixture(t)
  sent.length = 0
  hub.reports.save(daily(project), atHour(19))
  await hub.reports.tick(atHour(20))
  assert.equal(hub.snapshot().rows.length, 0)
  const first = await beginReport(hub, atHour(18, 10))
  engine.emit('disconnected', {})
  await first.done
  const second = await beginReport(hub, atHour(18, 11))
  engine.finish(second.active, '')
  await second.done
  assert.equal(sent.length, 0)
  assert.match(hub.snapshot().reports[0].status, /未发送/)
})
test('terminals are opt-in for desktop, bots and schedules, explicit open still works; previews stay local', async (t) => {
  const { hub, project, engine, sent, host, privateMsg } = await fixture(t)
  const opened = []
  host.openTerminal = (task, auto) => opened.push([task.thread, auto])
  sent.length = 0
  assert.equal(hub.snapshot().showTerminal, false)
  const { key } = await hub.perform({ op: 'previewReport', path: project, text: '试跑' })
  assert.equal(hub.snapshot().rows[0].full, false)
  assert.equal(opened.length, 0)
  await hub.perform({ op: 'terminal', key })
  assert.equal(opened[0][1], false)
  engine.finish(hub.slots.get('desktop').b.active.get(1))
  assert.equal(sent.length, 0)
  await hub.perform({ op: 'showTerminal', value: true })
  hub.reports.save(daily(project), atHour(17))
  const { active, done } = await beginReport(hub)
  assert.deepEqual(opened[1], [active.t.thread, true])
  engine.finish(active)
  await done
  await privateMsg('wecom', '测试')
  const task = hub.slots.get('wecom').b.active.get(1)
  assert.deepEqual(opened[2], [task.t.thread, true])
  engine.finish(task)
})

test('long histories initially transfer only a page and can be expanded', async (t) => {
  const { hub, project } = await fixture(t)
  const db = hub.slots.get('desktop').db
  const task = db.add(project, 'history')
  for (let i = 0; i < 32; i++) db.entry(task.id, 'user', 'desktop', String(i))
  const small = hub.history('desktop:' + task.id, 12)
  assert.equal(small.earlier, true)
  assert.equal(small.history.length, 12)
  assert.equal(small.history[0].body, '20')
  assert.equal(hub.history('desktop:' + task.id, 36).history.length, 32)
  assert.equal(hub.history('desktop:' + task.id, 36).earlier, false)
})
