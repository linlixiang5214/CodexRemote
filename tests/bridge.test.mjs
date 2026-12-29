import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { realpathSync, mkdtempSync, mkdirSync, writeFileSync, symlinkSync, rmSync } from 'node:fs'
import { tmpdir, homedir } from 'node:os'
import { join } from 'node:path'
import { Bridge, scrub } from '../dist/bridge.js'
import { Store, checkProject } from '../dist/store.js'
import { parseAction, parseEvent, parseMenu, renderCard, Feishu } from '../dist/feishu.js'
import { policy } from '../dist/rpc.js'

class Fake extends EventEmitter {
  calls = []
  n = 0
  close() {}
  async call(method, p) {
    this.calls.push([method, p])
    if (method === 'model/list')
      return {
        data: [
          {
            model: 'sample-a',
            isDefault: true,
            defaultReasoningEffort: 'low',
            supportedReasoningEfforts: [{ reasoningEffort: 'low' }, { reasoningEffort: 'high' }]
          },
          {
            model: 'sample-b',
            defaultReasoningEffort: 'medium',
            supportedReasoningEfforts: [{ reasoningEffort: 'medium' }, { reasoningEffort: 'high' }]
          }
        ]
      }
    if (method === 'config/read') return { config: {} }
    if (['thread/start', 'thread/fork', 'thread/resume'].includes(method))
      return {
        thread: { id: method === 'thread/resume' ? p.threadId : 'tid' + ++this.n, status: { type: 'idle' } },
        cwd: p.cwd,
        sandbox: { type: p.sandbox === 'danger-full-access' ? 'dangerFullAccess' : 'readOnly' },
        approvalPolicy: 'never'
      }
    if (method === 'turn/start') return { turn: { id: 'turn' + ++this.n } }
    return {}
  }
  complete(a, text = 'ok') {
    this.emit('item/completed', { threadId: a.t.thread, turnId: a.turn, item: { type: 'agentMessage', text } })
    this.emit('turn/completed', { threadId: a.t.thread, turn: { id: a.turn, status: 'completed' } })
  }
}
function setup(t, full = false) {
  const tmp = realpathSync(mkdtempSync(join(tmpdir(), 'feishu-bridge-'))),
    dir = join(tmp, 'project')
  mkdirSync(dir)
  let seq = 0
  const engine = new Fake(),
    sent = [],
    db = new Store(':memory:')
  const transport = {
    send: async (chat, text, buttons, panel) => {
      const id = 'out' + ++seq
      sent.push({ chat, text, buttons, id, panel })
      return id
    },
    upload: async (chat, name, bytes) => {
      sent.push({ chat, name, bytes })
      return 'file' + ++seq
    }
  }
  const events = []
  const b = new Bridge(
    db,
    engine,
    transport,
    [dir],
    join(tmp, 'state'),
    'private',
    (s) => events.push(s),
    true,
    full
  )
  const receive = async (text, fields = {}) => {
    await b.receive({ chat: 'd', user: 'u', tenant: 'p', id: 'm' + ++seq, text, ...fields })
    await b.flush()
    return sent.at(-1)
  }
  const bind = () => receive('/bind private')
  t.after(() => {
    db.close()
    rmSync(tmp, { recursive: true, force: true })
  })
  return { tmp, dir, engine, db, b, receive, bind, sent, transport, events }
}
test('requires private pairing, rejects other users, chats and tenants, deduplicates', async (t) => {
  const { db, receive, bind, engine, sent } = setup(t)
  await receive('hi')
  await receive('/bind x')
  assert.equal(db.owner(), undefined)
  await bind()
  for (const f of [{ user: 'unknown' }, { tenant: 'other' }, { chat: 'group' }]) await receive('/new 1 hi', f)
  assert.equal(engine.calls.length, 0)
  assert.equal(sent.length, 1)
  await receive('new', { id: 'same' })
  await receive('new', { id: 'same' })
  assert.deepEqual(
    engine.calls.map((i) => i[0]),
    ['thread/start', 'model/list', 'config/read', 'turn/start']
  )
})
test('reply routing steers only the referenced active turn and stop buttons expire', async (t) => {
  const { b, bind, engine, receive } = setup(t)
  await bind()
  const card = await receive('/new 1 first')
  await receive('/new 1 second')
  await receive('more', { ref: card.id })
  assert.equal(engine.calls.at(-1)[0], 'turn/steer')
  assert.equal(engine.calls.at(-1)[1].threadId, b.active.get(1).t.thread)
  engine.complete(b.active.get(1))
  await receive('#1 hello')
  await receive(card.buttons[0].cmd)
  assert.equal(engine.calls.at(-1)[0], 'turn/start')
  await receive('/stop 1')
  assert.equal(engine.calls.at(-1)[0], 'turn/interrupt')
})
test('approval is single-use, scoped to one turn, never expands network, and resets', async (t) => {
  const { b, engine, bind, receive } = setup(t)
  await bind()
  await receive('/new 1')
  const a = await receive('/write 1 make file'),
    cmd = a.buttons[0].cmd
  assert.equal(b.active.size, 0)
  await receive(cmd, { user: 'stranger' })
  assert.equal(b.active.size, 0)
  await receive(cmd)
  assert.deepEqual(engine.calls.at(-1)[1].sandboxPolicy, policy(true))
  assert.equal(engine.calls.at(-1)[1].sandboxPolicy.networkAccess, false)
  engine.complete(b.active.get(1))
  await receive(cmd)
  assert.equal(b.active.size, 0)
  await receive('next')
  assert.deepEqual(engine.calls.at(-1)[1].sandboxPolicy, policy(false))
})
test('denial, stale approval, independent session and workspace lock', async (t) => {
  const { b, engine, bind, receive } = setup(t)
  await bind()
  await receive('/new 1')
  const card = await receive('/write 1 change')
  await receive(card.buttons[1].cmd)
  await receive(card.buttons[0].cmd)
  assert.equal(b.active.size, 0)
  const again = await receive('/write 1 change')
  await receive('/new 1 reading')
  await receive(again.buttons[0].cmd)
  assert.equal(b.active.size, 1)
  engine.complete(b.active.get(2))
  const next = await receive('/write 1 change')
  await receive('#1 new input')
  await receive(next.buttons[0].cmd)
  assert.equal(b.active.get(1).write, false)
})
test('file pickup allows only approved top-level ordinary exports', async (t) => {
  const { tmp, dir, bind, receive } = setup(t)
  await bind()
  await receive('/new 1')
  mkdirSync(join(dir, 'RemoteExports'))
  writeFileSync(join(tmp, 'hidden.txt'), 'private')
  symlinkSync(join(tmp, 'hidden.txt'), join(dir, 'RemoteExports', 'ref.txt'))
  writeFileSync(join(dir, 'RemoteExports', 'ok.txt'), 'ok')
  for (const file of ['ref.txt', '../../hidden.txt', '/etc/passwd', '.env', 'x.js']) {
    const r = await receive('/file 1 ' + file)
    assert.match(r.text, /取件失败/)
  }
  assert.equal((await receive('/file 1 ok.txt')).bytes.toString(), 'ok')
  assert.throws(() => checkProject('/', tmp))
})
test('event and card parsing rejects group, bot, expired, irrelevant actions and wrong app', () => {
  const m = {
    message_id: 'm',
    chat_type: 'p2p',
    chat_id: 'd',
    create_time: '10000',
    message_type: 'text',
    content: '{"text":"hi"}'
  }
  const data = {
    app_id: 'app',
    tenant_key: 'p',
    sender: { sender_type: 'user', sender_id: { open_id: 'u' } },
    message: m
  }
  assert.equal(parseEvent(data, 'app', 10000).user, 'u')
  assert.equal(parseEvent(data, 'another', 10000), undefined)
  assert.equal(parseEvent(data, 'app', 500000), undefined)
  assert.equal(parseEvent({ ...data, message: { ...m, chat_type: 'group' } }, 'app', 10000), undefined)
  assert.equal(parseEvent({ ...data, sender: { sender_type: 'app' } }, 'app', 10000), undefined)
  const evt = {
    app_id: 'app',
    event_id: 'a',
    context: { open_chat_id: 'd' },
    operator: { open_id: 'u', tenant_key: 'p' },
    action: { value: { cmd: '/status 1' } }
  }
  assert.equal(parseAction(evt, 'app').text, '/status 1')
  evt.action.value.cmd = '/new 1 test'
  assert.equal(parseAction(evt, 'app'), undefined)
})
test('message previews scrub common credential formats', () => {
  const safe = scrub('token=example_hidden\n-----BEGIN PRIVATE KEY-----\nprivate\n-----END PRIVATE KEY-----')
  assert.doesNotMatch(safe, /example_hidden|private/)
})
test('store rejects replay after restart and marks interrupted jobs', (t) => {
  const { dir } = setup(t)
  let db = new Store(join(dir, 'state.sqlite'))
  db.claim('old')
  const job = db.add(dir, 't1')
  db.update(job, '运行中')
  db.close()
  db = new Store(join(dir, 'state.sqlite'))
  assert.equal(db.claim('old'), false)
  assert.equal(db.task(1).state, '中断')
  db.close()
})
test('authorised working directories, terminal and per-session continuation', async (t) => {
  const { dir, tmp, bind, receive, b, db, events } = setup(t)
  const folder = join(tmp, "另一个 工作'目录")
  mkdirSync(folder)
  b.projects.push(folder)
  await bind()
  assert.ok((await receive('/pwd')).text.includes(dir))
  const projects = await receive('项目')
  assert.equal(projects.panel.projects[1].cmd, '/cd 2')
  assert.equal(projects.panel.projects[0].kind, 'primary')
  await receive('/cd ' + tmp)
  assert.equal(db.current(), 1)
  await receive('/cd ' + folder)
  assert.equal(db.current(), 1)
  await receive('/cd 2')
  assert.equal(db.current(), 2)
  assert.equal(events.at(-1), 'tasks')
  assert.ok((await receive('工作目录')).text.includes(folder))
  await receive('/new 继续')
  assert.equal(db.task(3).project, folder)
  await receive('/terminal 3', { user: 'other' })
  assert.ok(!events.includes('open:3'))
  await receive('终端')
  assert.equal(events.at(-1), 'open:3')
  await receive('/use 1')
  assert.equal(db.current(), 1)
  assert.ok((await receive('会话')).text.includes(dir))
  assert.ok(!(await receive('会话')).text.includes(folder))
})
test('same card shows progress, sanitizes steps, ticks without tools and finishes', async (t) => {
  t.mock.timers.enable({ apis: ['Date', 'setTimeout', 'setInterval'], now: 1000000 })
  const { transport, bind, engine, receive, b, dir, sent } = setup(t)
  const patches = []
  transport.patch = async (id, text, buttons, panel) => {
    patches.push({ id, text, buttons, panel })
  }
  await bind()
  const first = await receive('/new 1 分析文件 token=hiddenValue')
  const a = b.active.get(1)
  const ids = { threadId: a.t.thread, turnId: a.turn }
  assert.ok(first.text.includes(dir))
  assert.doesNotMatch(first.text, /hiddenValue/)
  engine.emit('item/completed', { ...ids, item: { type: 'reasoning', text: 'hiddenValue' } })
  engine.emit('item/started', {
    ...ids,
    item: {
      type: 'commandExecution',
      command: 'cat raw-command',
      commandActions: [{ type: 'read', path: '/work/main.ts' }]
    }
  })
  t.mock.timers.tick(2200)
  await b.flush()
  assert.equal(patches.at(-1).id, first.id)
  assert.match(patches.at(-1).text, /正在读取 main.ts/)
  t.mock.timers.tick(5400)
  await b.flush()
  assert.match(patches.at(-1).panel.note, /7 秒/)
  engine.emit('turn/plan/updated', { ...ids, plan: [{ step: '运行测试', status: 'inProgress' }] })
  engine.emit('item/completed', {
    ...ids,
    item: { type: 'commandExecution', command: 'npm test', aggregatedOutput: 'raw-command' }
  })
  t.mock.timers.tick(2400)
  await b.flush()
  assert.match(patches.at(-1).text, /计划进度 0\/1/)
  engine.complete(a, 'done')
  await b.flush()
  assert.match(patches.at(-1).panel.note, /已完成/)
  assert.equal(patches.at(-1).text, dir + '\ndone')
  assert.ok(patches.every((p) => p.id === first.id && !/raw-command|hiddenValue/.test(p.text)))
  assert.deepEqual(patches.at(-1).buttons, [])
  assert.equal(sent.length, 2)
  const count = patches.length
  t.mock.timers.tick(30000)
  await b.flush()
  assert.equal(patches.length, count)
})
test('local CLI turns are not relayed and block overlapping remote work', async (t) => {
  const { transport, bind, engine, receive, sent, b } = setup(t)
  await bind()
  await receive('/new 1')
  const threadId = b.db.task(1).thread
  const start = sent.length
  engine.emit('turn/started', { threadId, turn: { id: 'local' } })
  engine.emit('item/completed', { threadId, turnId: 'local', item: { type: 'agentMessage', text: 'personal' } })
  await b.flush()
  assert.equal(sent.length, start)
  assert.match((await receive('more')).text, /正在|正由/)
  engine.emit('turn/completed', { threadId, turn: { id: 'local', status: 'completed' } })
  await receive('continue')
  assert.equal(b.active.size, 1)
})
test('card actions accept specific numeric targets only', () => {
  const cmd = (c) => parseAction({ app_id: 'x', event_id: 'a', action: { value: { cmd: c } } }, 'x')
  for (const c of ['/terminal 7', '/cd 3', '/use 2']) assert.equal(cmd(c).text, c)
  for (const c of ['/cd /tmp', '/cd 0', '/cd 4', '/cd 01', '/terminal 2; pwd', '/use 1 hi'])
    assert.equal(cmd(c), undefined)
})
test('minimal task cards, settings scoped to one session, clear preserves historic replies', async (t) => {
  const { transport, bind, engine, receive, b, dir, db } = setup(t, true)
  const updates = []
  transport.patch = async (id, text, buttons, panel) => {
    updates.push({ id, card: renderCard(text, buttons, panel) })
  }
  await bind()
  const first = await receive('one')
  assert.deepEqual(engine.calls.at(-1)[1].sandboxPolicy, { type: 'dangerFullAccess' })
  assert.equal(engine.calls.at(-1)[1].approvalPolicy, 'never')
  assert.deepEqual(first.panel.menus, [])
  assert.deepEqual(first.panel.projects, [])
  assert.deepEqual(
    first.buttons.map((b) => b.label),
    ['停止']
  )
  engine.complete(b.active.get(1), 'Answer')
  await b.flush()
  const { card, id } = updates.at(-1)
  assert.equal(id, first.id)
  assert.equal(card.header, undefined)
  assert.equal(card.body.elements.length, 1)
  assert.equal(card.body.elements[0].text.content, 'Answer')
  const menu = await receive('设置')
  assert.match(menu.panel.note, /完全控制/)
  assert.equal(menu.panel.menus[0].selected, 'sample-a')
  assert.equal(menu.panel.menus[1].selected, 'low')
  const footer = renderCard(menu.text, menu.buttons, menu.panel).body.elements.at(-1)
  assert.equal(footer.flex_mode, 'none')
  assert.deepEqual(
    footer.columns.map((x) => x.elements[0].behaviors[0].value.cmd),
    ['/model 1', '/effort 1', '/terminal 1']
  )
  await receive('/model 1 sample-b', { origin: menu.id, user: 'stranger' })
  await receive('/model 1 sample-b', { origin: id })
  assert.equal(b.models.get(1).model, 'sample-a')
  await receive('/model 1 sample-b', { origin: menu.id })
  assert.equal(b.models.get(1).effort, 'medium')
  await receive('/effort 1 high', { origin: menu.id })
  assert.match(updates.at(-1).card.body.elements.at(-2).text.content, /sample-b · 高/)
  await receive('/clear 1')
  assert.equal(db.current(), 2)
  assert.equal(db.ref(id), 1)
  assert.notEqual(db.task(1).thread, db.task(2).thread)
  assert.equal(db.task(1).project, dir)
  assert.equal(updates.at(-1).id, menu.id)
  await receive('next')
  const payload = engine.calls.at(-1)[1]
  assert.equal(payload.model, 'sample-b')
  assert.equal(payload.effort, 'high')
  assert.equal(payload.threadId, db.task(2).thread)
})
test('dropdown actions require a real origin and strictly formatted option', () => {
  const evt = {
    app_id: 'app',
    event_id: 'evt',
    context: { open_chat_id: 'd', open_message_id: 'mid' },
    action: { value: { cmd: '/model 2' }, option: 'sample-a' }
  }
  assert.equal(parseAction(evt, 'app').text, '/model 2 sample-a')
  assert.equal(parseAction({ ...evt, context: {} }, 'app'), undefined)
  evt.action.option = 'bad; pwd'
  assert.equal(parseAction(evt, 'app'), undefined)
})
test('public streaming text updates, reasoning streams are ignored', async (t) => {
  const { engine, bind, receive, b } = setup(t)
  await bind()
  await receive('go')
  const a = b.active.get(1)
  const ids = { threadId: a.t.thread, turnId: a.turn, itemId: 'public' }
  engine.emit('item/started', { ...ids, item: { type: 'agentMessage', id: 'public', phase: 'commentary' } })
  engine.emit('item/reasoning/textDelta', { ...ids, delta: 'private.' })
  engine.emit('item/agentMessage/delta', { ...ids, delta: '正在检查编译结果。后面' })
  assert.equal(a.progress.summary, '正在检查编译结果。')
})
const voice = { key: 'file_v3_12345-abc', duration: 3410 }
function voicePacket(type = 'audio', extra = {}) {
  return {
    app_id: 'app',
    tenant_key: 'p',
    sender: { sender_id: { open_id: 'u' }, sender_type: 'user' },
    message: {
      message_id: 'm-audio',
      chat_id: 'd',
      chat_type: 'p2p',
      message_type: type,
      create_time: '10000',
      content: JSON.stringify({ file_key: voice.key, duration: voice.duration, ...extra })
    }
  }
}
test('Feishu audio packets and deliberately named attachments are recognized', () => {
  assert.deepEqual(parseEvent(voicePacket(), 'app', 10000).voice, voice)
  assert.deepEqual(parseEvent(voicePacket('file', { file_name: '语音指令.opus' }), 'app', 10000).voice, voice)
  for (const file_name of ['会议.mp3', '语音指令.txt', '附件.m4a'])
    assert.equal(parseEvent(voicePacket('file', { file_name }), 'app', 10000), undefined)
  assert.equal(parseEvent(voicePacket('audio', { file_key: '../../voice' }), 'app', 10000), undefined)
  const group = voicePacket()
  group.message.chat_type = 'group'
  assert.equal(parseEvent(group, 'app', 10000), undefined)
})
test('voice uploads are downloaded only after binding, identity checks and deduplication', async (t) => {
  const { b, transport, receive, engine, bind, db } = setup(t, true)
  const downloads = []
  transport.transcribe = async (mid, v) => {
    downloads.push([mid, v])
    return '请查看项目'
  }
  await receive('', { voice })
  await bind()
  for (const f of [{ chat: 'other' }, { user: 'other' }, { tenant: 'other' }])
    await receive('', { voice, ...f })
  assert.equal(downloads.length, 0)
  await receive('', { voice, id: 'recording1' })
  await receive('', { voice, id: 'recording1' })
  assert.deepEqual(downloads, [['recording1', voice]])
  assert.equal(db.ref('recording1'), 1)
  assert.equal(engine.calls.at(-1)[0], 'turn/start')
  assert.equal(engine.calls.at(-1)[1].input[0].text, '请查看项目')
  assert.equal(engine.calls.at(-1)[1].sandboxPolicy.type, 'dangerFullAccess')
  assert.equal(b.active.size, 1)
})
test('voice transcript, updates and answer use one project card', async (t) => {
  const { transport, b, engine, bind, receive, sent, dir } = setup(t, true)
  const changes = []
  transport.transcribe = async () => '请检查文件。'
  transport.patch = async (id, text, buttons, panel) => {
    changes.push({ id, view: renderCard(text, buttons, panel) })
  }
  await bind()
  const receipt = await receive('', { voice })
  assert.match(receipt.text, /正在 Mac 上转写语音/)
  assert.equal(changes[0].id, receipt.id)
  assert.match(changes[0].view.body.elements[0].text.content, /请检查文件/)
  engine.complete(b.active.get(1), '已完成。')
  await b.flush()
  const last = changes.at(-1)
  assert.equal(last.id, receipt.id)
  assert.equal(last.view.body.elements[0].text.content, '语音原文 · 请检查文件。')
  assert.equal(last.view.body.elements[2].text.content, '已完成。')
  assert.equal(last.view.body.elements.length, 3)
  assert.doesNotMatch(JSON.stringify(last.view), /Clear|select_static|button/)
  assert.equal(sent.length, 2)
})
test('invalid or oversized voice never starts a turn and failed recognition can be retried', async (t) => {
  const { transport, engine, receive, bind } = setup(t)
  let downloads = 0
  transport.transcribe = async () => {
    downloads++
    return '。'
  }
  await bind()
  await receive('', { voice: { ...voice, duration: 150000 } })
  assert.equal(downloads, 0)
  await receive('', { voice })
  transport.transcribe = async () => {
    throw Error('sensitive')
  }
  await receive('', { voice })
  assert.equal(
    engine.calls.some(([m]) => m === 'turn/start'),
    false
  )
  transport.transcribe = async () => '/clear'
  await receive('', { voice })
  assert.equal(engine.calls.at(-1)[1].input[0].text, '/clear')
})
test('recording can be cancelled while transcription is in progress', async (t) => {
  const { b, transport, bind, engine, sent } = setup(t)
  await bind()
  transport.transcribe = async () => new Promise(() => {})
  transport.patch = async (id, text) => {
    sent.push({ id, text })
  }
  const event = { user: 'u', tenant: 'p', chat: 'd', id: 'rec', voice, text: '' }
  await b.receive(event)
  const cancel = sent.at(-1).buttons[0].cmd
  await b.receive({ ...event, id: 'cancel', voice: undefined, text: cancel })
  await b.flush()
  assert.match(sent.at(-1).text, /已取消/)
  assert.equal(
    engine.calls.some(([m]) => m === 'turn/start'),
    false
  )
})
test('quoted voice appends only to the targeted running turn', async (t) => {
  const { transport, b, engine, bind, receive } = setup(t)
  await bind()
  const first = await receive('first')
  await receive('/new 1 second')
  transport.transcribe = async () => '再检查一次'
  await receive('', { ref: first.id, voice })
  assert.equal(engine.calls.at(-1)[0], 'turn/steer')
  assert.equal(engine.calls.at(-1)[1].expectedTurnId, b.active.get(1).turn)
  assert.equal(b.active.get(1).transcript, '再检查一次')
  assert.equal(b.active.get(2).transcript, undefined)
})
test('recover an unsaved empty session after restart without replacing real history', async (t) => {
  const { db, b, receive, engine, transport, dir, tmp, bind } = setup(t, true)
  await bind()
  await receive('/new 1')
  const old = db.task(1)
  b.models.set(1, 'sample-b', 'high')
  const restart = new Bridge(db, engine, transport, [dir], join(tmp, 'state'), 'none', () => {}, true, true)
  const call = engine.call.bind(engine)
  engine.call = async (name, p) => {
    if (name === 'thread/resume') throw Error('Codex missing rollout')
    return call(name, p)
  }
  transport.transcribe = async () => '测试'
  const e = { user: 'u', chat: 'd', tenant: 'p', id: 'afterrestart', voice, text: '' }
  await restart.receive(e)
  await restart.flush()
  assert.notEqual(db.task(1).thread, old.thread)
  assert.equal(db.current(), 1)
  assert.equal(engine.calls.at(-1)[1].model, 'sample-b')
  engine.complete(restart.active.get(1))
  await restart.flush()
  const last = db.task(1)
  const next = new Bridge(db, engine, transport, [dir], join(tmp, 'state'), 'none', () => {}, true, true)
  await next.receive({ ...e, id: 'not-empty' })
  await next.flush()
  assert.equal(db.task(1).thread, last.thread)
  assert.equal(next.active.size, 0)
})
test('three fixed tabs restore per-project context, keep active task and patch only the navigation card', async (t) => {
  const { b, tmp, dir, engine, bind, db, transport, sent, receive } = setup(t, true)
  const second = join(tmp, 'second')
  mkdirSync(second)
  b.projects.push(second, homedir())
  const patches = []
  transport.patch = async (id, text, buttons, panel) =>
    patches.push({ id, text, card: renderCard(text, buttons, panel) })
  await bind()
  const active = await receive('first')
  const original = b.active.get(1)
  const nav = await receive('/cd 2', { origin: active.id })
  assert.notEqual(nav.id, active.id)
  assert.equal(db.current(), 2)
  const count = sent.length
  await receive('/cd 3', { origin: nav.id })
  const header = patches.at(-1).card.body.elements
  assert.deepEqual(
    header[0].columns.map((c) => c.elements[0].text.content),
    ['project', 'second', '主目录']
  )
  assert.deepEqual(
    header[0].columns.map((c) => c.elements[0].type),
    ['default', 'default', 'primary']
  )
  assert.equal(header[1].text.content, homedir() + '/')
  assert.equal(db.task(3).project, homedir())
  assert.equal(patches.at(-1).id, nav.id)
  assert.equal(db.ref(nav.id), 3)
  await receive('/cd 2', { origin: nav.id })
  await receive('/settings 2', { origin: nav.id, menu: false })
  await receive('/settings', { menu: true, chat: '' })
  await receive('/model 2 sample-b high', { origin: nav.id })
  await receive('/cd 1', { origin: nav.id })
  assert.equal(sent.length, count)
  assert.equal(db.current(), 1)
  assert.equal(b.active.get(1), original)
  assert.equal(original.t.project, dir)
  engine.complete(original, 'result')
  await b.flush()
  assert.equal(patches.at(-1).id, active.id)
  assert.equal(db.ref(active.id), 1)
  await receive('/cd 2', { origin: nav.id })
  assert.equal(db.current(), 2)
  assert.equal(db.list().length, 3)
  await receive('continue')
  const turn = engine.calls.at(-1)[1]
  assert.equal(turn.cwd, second)
  assert.equal(turn.model, 'sample-b')
  assert.equal(turn.effort, 'high')
  assert.equal(turn.threadId, db.task(2).thread)
  engine.complete(b.active.get(2))
  await b.flush()
})
test('obsolete project is not selected after restart and its history is preserved', async (t) => {
  const { db, engine, dir, tmp, transport } = setup(t)
  const old = db.add(tmp, 'old')
  const newer = new Bridge(db, engine, transport, [dir], join(tmp, 'state'), '', () => {})
  assert.equal(newer.db.current(), 0)
  assert.equal(db.task(old.id).thread, 'old')
  const a = db.add(dir, 'a')
  db.add(dir, 'b')
  db.select(a.id)
  db.select(old.id)
  new Bridge(db, engine, transport, [dir], join(tmp, 'state'), '', () => {})
  assert.equal(db.current(), a.id)
})
test('home requires an exact explicit choice and cannot grant workspace write in restricted mode', async (t) => {
  const { tmp, b, bind, receive } = setup(t)
  assert.throws(() => checkProject(homedir(), tmp))
  assert.throws(() => checkProject(homedir() + '/.', tmp, true))
  assert.throws(() => checkProject('/', tmp, true))
  assert.equal(checkProject(homedir(), tmp, true), homedir())
  b.projects.push(homedir())
  await bind()
  await receive('/cd 2')
  assert.match((await receive('/write 1 example')).text, /只读/)
})

test('menu dispatch authenticates app, timestamp, owner and tenant, no arbitrary menu commands', async (t) => {
  const { b, db, receive, bind, sent, transport } = setup(t)
  const v = {
    event_id: 'one',
    create_time: String(Date.now()),
    app_id: 'app',
    tenant_key: 'p',
    event_key: 'codex_sessions',
    operator: { operator_id: { open_id: 'u' } }
  }
  const e = parseMenu(v, 'app')
  assert.equal(e.text, '/list')
  for (const f of [
    { app_id: 'wrong' },
    { create_time: '1' },
    { event_key: '/stop 1' },
    { tenant_key: '' },
    { operator: {} }
  ])
    assert.equal(parseMenu({ ...v, ...f }, 'app'), undefined)
  await b.receive(e)
  assert.equal(sent.length, 0)
  await bind()
  await b.receive({ ...e, user: 'stranger' })
  await b.receive({ ...e, tenant: 'unknown' })
  await b.receive({ ...e, text: '/new bad' })
  assert.equal(db.current(), 0)
  await b.receive(e)
  await b.receive(e)
  await b.flush()
  assert.equal(db.current(), 1)
  assert.equal(sent.length, 2)
  const nav = sent.at(-1)
  assert.equal(nav.chat, 'd')
  assert.equal(nav.panel.kind, 'directory')
  const patch = []
  transport.patch = async (id, text, buttons, panel) => patch.push({ id, panel })
  await b.receive(parseMenu({ ...v, event_id: 'two', event_key: 'codex_new' }, 'app'))
  await b.flush()
  assert.equal(patch.at(-1).panel.kind, 'new')
  assert.equal(patch.at(-1).id, nav.id)
  await receive('/pick 1', { origin: nav.id })
  assert.equal(db.current(), 2)
  await receive('/pick 1', { origin: nav.id })
  assert.equal(db.current(), 2)
  assert.equal(parseMenu({ ...v, event_key: 'codex_settings' }, 'app').text, '/settings')
})

function withTopics(transport) {
  const send = transport.send,
    log = []
  transport.topics = true
  transport.send = async (chat, text, buttons, panel, topic) => {
    const id = await send(chat, text, buttons, panel)
    if (topic) {
      topic.tid = 'omt_' + topic.task
      topic.link = 'https://applink.feishu.cn/client/message/link/' + id
    }
    log.push({ id, chat, text, topic: topic?.tid, root: topic?.root, panel, buttons })
    return id
  }
  transport.patch = async (id, text, buttons, panel) => log.push({ id, text, panel, buttons, patch: true })
  return log
}
test('two same-project topics keep text, voice and progress separate without changing default', async (t) => {
  const { b, db, transport, bind, receive, engine } = setup(t, true)
  const log = withTopics(transport)
  await bind()
  await receive('/new 1')
  await receive('/new 1')
  const one = db.topic(1),
    two = db.topic(2)
  assert.notEqual(one.root, two.root)
  assert.equal(log.at(-1).topic, two.tid)
  const first = await receive('hello', { thread: one.tid, root: one.root })
  assert.equal(log.at(-1).root, one.root)
  assert.equal(b.active.get(1).t.thread, db.task(1).thread)
  assert.equal(db.current(), 2)
  transport.transcribe = async () => '补充要求'
  await receive('', { voice, thread: one.tid, ref: first.id, root: one.root })
  assert.equal(engine.calls.at(-1)[0], 'turn/steer')
  engine.complete(b.active.get(1), 'reply 1')
  await b.flush()
  assert.equal(log.at(-1).id, first.id)
  assert.deepEqual(log.at(-1).buttons, [])
  await receive('', { voice, thread: two.tid })
  assert.equal(b.active.get(2).t.thread, db.task(2).thread)
  assert.equal(log.filter((l) => l.topic === two.tid).at(-1).id, b.active.get(2).card)
  engine.complete(b.active.get(2), 'reply 2')
  await b.flush()
  await receive('again', { thread: one.tid, root: one.root })
  assert.equal(log.at(-1).root, one.root)
  assert.equal(log.filter((l) => l.topic === undefined && !l.patch).length, 3)
  assert.equal(db.get('title:1'), 'hello')
  const nav = await receive('会话')
  assert.equal(nav.panel.entries.length, 2)
  const choice = nav.panel.entries.find((x) => x.cmd === '/use 1')
  assert.equal(choice.url, db.topic(1).link)
  assert.match(JSON.stringify(renderCard(nav.text, nav.buttons, nav.panel)), /open_url/)
})
test('unknown, conflicting and stale reply IDs never fall through to current session', async (t) => {
  const { b, db, transport, bind, receive, engine } = setup(t)
  withTopics(transport)
  await bind()
  await receive('/new 1')
  await receive('/new 1')
  const a = db.topic(1),
    c = db.topic(2)
  for (const f of [
    { thread: 'missing' },
    { thread: a.tid, root: c.root },
    { thread: c.tid, ref: a.root },
    { thread: 'missing', root: c.root }
  ])
    await receive('forbidden', f)
  await receive('#2 forbidden', { thread: a.tid })
  assert.equal(
    engine.calls.some(([m]) => m === 'turn/start'),
    false
  )
  assert.throws(() => db.saveTopic({ ...a, root: c.root }))
  assert.throws(() => db.saveTopic({ ...a, tid: 'wrong' }))
  db.db.exec('DELETE FROM messages')
  await receive('hello', { thread: a.tid, root: a.root })
  assert.equal(b.active.has(1), true)
})
test('Feishu replies to root, records link, keeps fallback and uploads in thread', async () => {
  const calls = []
  const f = Object.create(Feishu.prototype)
  f.client = {
    im: {
      v1: {
        message: {
          create: async () => {
            throw Error('must not post in main chat')
          },
          reply: async (q) => {
            calls.push(q)
            if (calls.length === 1) throw { response: { data: { code: 230099 } } }
            return {
              code: 0,
              data: {
                message_id: 'answer',
                thread_id: 'topic',
                chat_id: 'd',
                message_app_link: 'https://applink.feishu.cn/client/message/link/demo'
              }
            }
          }
        },
        image: { create: async () => ({ image_key: 'x' }) }
      }
    }
  }
  const topic = { root: 'root', tid: '', task: 1, link: '' }
  await f.send('d', 'folder\nbody', [], { kind: 'task', menus: [], projects: [], transcript: '你好' }, topic)
  await f.upload('d', 'image.png', Buffer.alloc(1), topic)
  assert.equal(calls.length, 3)
  assert.ok(calls.every((q) => q.path.message_id === 'root' && q.data.reply_in_thread === true))
  assert.match(calls[1].data.content, /你好/)
  assert.equal(topic.tid, 'topic')
  assert.match(topic.link, /applink/)
})
test('incoming Feishu topic and target selector are strictly parsed', () => {
  const v = voicePacket()
  v.message.thread_id = 'topic1'
  v.message.root_id = 'root'
  v.message.parent_id = 'parent'
  assert.equal(parseEvent(v, 'app', 10000).thread, 'topic1')
  const action = {
    app_id: 'a',
    event_id: 'e',
    context: { open_message_id: 'm' },
    action: { value: { cmd: '/target' }, option: '15' }
  }
  assert.equal(parseAction(action, 'a').text, '/settings 15')
  action.action.option = '15 other'
  assert.equal(parseAction(action, 'a'), undefined)
})

test('one visible preview and one navigation card, no duplicate on repeated selection', async (t) => {
  const { transport, receive, db, bind, b, engine } = setup(t, true)
  transport.topics = true
  const send = transport.send
  let forwards = 0
  transport.send = async (c, txt, btn, panel, topic) => {
    if (topic) topic.tid = 'tid' + topic.task
    return send(c, txt, btn, panel)
  }
  const changes = [],
    names = []
  transport.patch = async (id, text, buttons, panel) => changes.push({ id, panel })
  transport.forward = async () => 'preview' + ++forwards
  transport.rename = async (id, text) => names.push([id, text])
  await bind()
  const menu = await receive('/choose', { menu: true, chat: '' })
  await receive('/pick 1', { origin: menu.id })
  const a = db.topic(1)
  await receive('/list', { menu: true, chat: '' })
  assert.equal(db.get('nav150'), menu.id)
  assert.equal(changes.at(-1).panel.target, undefined)
  await receive('/use 1', { origin: menu.id })
  assert.equal(forwards, 0)
  await receive('检查首页', { thread: a.tid, root: a.root })
  assert.equal(names.length, 1)
  assert.equal(names[0][0], a.root)
  assert.match(names[0][1], /检查首页/)
  assert.match(changes.at(-1).panel.entries[0].label, /运行中/)
  engine.complete(b.active.get(1), '好了')
  await b.flush()
  assert.match(changes.at(-1).panel.entries[0].label, /已完成/)
  await receive('/new 1')
  await receive('/use 1', { origin: menu.id })
  await receive('/use 1', { origin: menu.id })
  assert.equal(forwards, 1)
  assert.equal(db.current(), 1)
})
test('directory pagination and secondary settings do not change default or touch task cards', async (t) => {
  const { b, db, dir, bind, transport, receive } = setup(t, true)
  await bind()
  for (let i = 0; i < 17; i++) db.add(dir, 'manual' + i)
  const updates = []
  transport.patch = async (id, text, buttons, panel) => updates.push({ id, buttons, panel })
  const nav = await receive('会话')
  assert.equal(nav.panel.entries.length, 6)
  await receive('/page 1 2', { origin: nav.id })
  assert.equal(updates.at(-1).panel.entries.length, 5)
  await receive('/settings', { menu: true, chat: '' })
  await receive('/settings 1', { origin: nav.id })
  await receive('/model 1 sample-b high', { origin: nav.id })
  assert.equal(b.models.get(1).model, 'sample-b')
  assert.equal(db.current(), 17)
  assert.equal(b.models.get(17).model, 'sample-a')
  assert.equal(updates.at(-1).panel.kind, 'settings')
})
test('SQLite retains permanent topic binding across restart independently of reference expiry', (t) => {
  const { dir } = setup(t)
  const file = join(dir, 'reopen.sqlite'),
    db = new Store(file)
  const a = db.add(dir, 'cli1'),
    other = db.add(dir, 'cli2')
  db.saveTopic({ task: a.id, root: 'root', tid: 'thread-a', link: '' })
  db.db.exec('DELETE FROM messages')
  db.close()
  const restored = new Store(file)
  assert.equal(restored.byRoot('root').task, a.id)
  assert.equal(restored.byThread('thread-a').task, a.id)
  assert.equal(restored.current(), other.id)
  assert.throws(() => restored.saveTopic({ task: other.id, root: 'other', tid: 'thread-a', link: '' }))
  restored.close()
})
