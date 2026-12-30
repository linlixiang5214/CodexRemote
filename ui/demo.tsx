// Standalone, synthetic-only walkthrough. The distribution does not import this module.
import { createRoot } from 'react-dom/client'
import { App } from './app'
import type { DesktopAPI, Snapshot, Conversation, Origin } from '../src/types'
const start = Date.now()
const at = (minutes: number) => start - minutes * 60000
const paths = ['/Demo/产品文档', '/Demo/移动端', '/Demo/官网']
const names = ['产品文档', '移动端', '官网']
const state: Snapshot = {
  reports: [],
  showTerminal: false,
  projects: paths,
  channels: [
    {
      im: 'feishu',
      app: '演示账号',
      enabled: true,
      paired: true,
      status: '在线',
      error: '',
      full: true,
      paths: paths.slice(0, 2)
    },
    {
      im: 'wecom',
      app: '演示账号',
      enabled: true,
      paired: true,
      status: '在线',
      error: '',
      full: true,
      paths: paths.slice(0, 3)
    }
  ],
  rows: [],
  rooms: [
    { id: 1, im: 'wecom', name: '产品与研发' },
    { id: 2, im: 'feishu', name: '版本发布组' }
  ],
  tickets: [
    {
      id: 8,
      room: 1,
      summary: '整理 Android 端的验收清单',
      task: '',
      state: '待处理',
      updated: at(1),
      posts: [
        {
          kind: '群提交',
          body: '根据本周的变更，整理一份 Android 端回归清单，标明建议的验证顺序。',
          ts: at(1)
        }
      ]
    },
    {
      id: 7,
      room: 2,
      summary: '整理本周发布说明',
      task: 'demo-1',
      state: '待确认',
      updated: at(5),
      posts: [
        { kind: '群提交', body: '麻烦整理一下本周的发布说明，给测试同学确认。', ts: at(31) },
        { kind: '群反馈', body: '请把需要关注的风险点放在最后。', ts: at(10) }
      ]
    }
  ],
  login: '已登录',
  error: '',
  startup: false
}
const histories: Record<string, Conversation> = {}
function add(
  from: Origin,
  n: number,
  i: number,
  age: number,
  title: string,
  ask: string,
  answer: string,
  progress: string[] = []
) {
  const key = 'demo-' + (state.rows.length + 1)
  state.rows.push({
    key,
    id: n,
    from,
    title,
    project: names[i] || '临时项目',
    path: paths[i],
    updated: at(age),
    state: progress.length ? '运行中' : '已完成',
    live: !!progress.length,
    active: !!progress.length,
    detail: progress.length ? '1 分 25 秒 · 正在检查测试结果' : '',
    full: true,
    team: false,
    write: false
  })
  histories[key] = {
    answer,
    progress,
    history: [{ role: 'user', source: from, body: ask, task: n, id: 1, ts: at(age + 4) }]
  }
  if (answer)
    histories[key].history.push({
      role: 'answer',
      source: 'codex',
      body: answer,
      task: n,
      id: 2,
      ts: at(age)
    })
  return key
}
add(
  'feishu',
  12,
  0,
  2,
  '整理本周发布说明',
  '整理本周的发布说明，重点写清楚用户能感知的变化，最后列出需要回归的地方。',
  '本周更新集中在**消息同步**和**登录体验**，可以把下面这段发给测试组。\n\n### 本周更新\n- 手机和桌面端现在会同步已读状态。\n- 切换账号后，草稿会保存在对应的账号下。\n- 弱网重新登录时，页面会保留上次填写的内容。\n\n### 建议回归\n先测试两个设备同时在线时的已读状态，再确认账号切换后不会显示其他账号的草稿。'
)
add('wecom', 7, 1, 6, '检查弱网下的消息重试', '看一下弱网恢复后消息会不会重复发送。', '', [
  '已找到消息重试入口，正在核对重复提交的处理。',
  '✓ 检查重试策略',
  '› 验证离线后的消息队列',
  '○ 汇总测试结论'
])
add(
  'desktop',
  15,
  2,
  18,
  '核对首页文案',
  '首页的中英文文案都对齐了吗？',
  '已核对首页，两个版本的标题和按钮含义一致。'
)
add(
  'feishu',
  11,
  1,
  47,
  '梳理登录流程',
  '梳理登录流程，指出异常分支。',
  '登录包括验证码、账号校验和状态恢复。需要额外验证验证码过期的场景。'
)
add(
  'desktop',
  14,
  0,
  82,
  '更新接口文档目录',
  '列出还没记录的接口。',
  '缺少两项说明，分别是草稿恢复和登录设备列表。'
)
add('wecom', 6, 2, 155, '对比两版导航结构', '对比两版导航结构。', '新版把帮助入口移到了导航栏右侧。')
if (location.hash === '#setup') {
  state.previous = ['feishu', 'wecom']
  state.rooms = []
  state.tickets = []
  state.rows = []
  for (const c of state.channels)
    Object.assign(c, { app: '', enabled: false, paired: false, status: '未配置', paths: [] })
}
const api: DesktopAPI = {
  watch() {
    return () => {}
  },
  snapshot: async () => structuredClone(state),
  history: async (key) => structuredClone(histories[key]),
  async perform(a) {
    const note = '离线演示 · 所有操作仅在本页模拟'
    const row = 'key' in a ? state.rows.find((t) => t.key === a.key) : undefined
    switch (a.op) {
      case 'showTerminal':
        state.showTerminal = a.value
        break
      case 'saveReport': {
        const p = { ...a.draft, id: a.draft.id || String(Date.now()), enabled: true, status: '', task: '' }
        state.reports = [p, ...state.reports.filter((item) => item.id !== p.id)]
        break
      }
      case 'removeReport':
        state.reports = state.reports.filter((item) => item.id !== a.id)
        break
      case 'toggleReport':
        state.reports.find((item) => item.id === a.id)!.enabled = a.value
        break
      case 'previewReport': {
        const key = add(
          'desktop',
          state.rows.length + 1,
          paths.indexOf(a.path),
          0,
          '每日汇报 · 试跑',
          a.text,
          '**离线示例**\n\n今天更新了验收清单。弱网测试结果仍待确认，建议明天优先复测。'
        )
        state.rows.find((item) => item.key === key)!.full = false
        return { key, note }
      }
      case 'send': {
        let key = a.key
        const body = '这是离线演示回复。正式版会把此任务交给本机 Codex，并在这里显示进度与结果。'
        if (!key)
          key = add(
            a.target || 'desktop',
            state.rows.length + 1,
            paths.indexOf(a.path),
            0,
            a.text.slice(0, 24),
            a.text,
            body
          )
        else
          histories[key].history.push(
            { id: Date.now(), task: 0, role: 'user', source: 'desktop', body: a.text, ts: Date.now() },
            { id: Date.now() + 1, task: 0, role: 'answer', source: 'codex', body, ts: Date.now() }
          )
        if (a.ticket)
          Object.assign(
            state.tickets.find((t) => t.id === a.ticket)!,
            { task: key, state: '待确认' }
          )
        const r = state.rows.find((t) => t.key === key)!
        if (!a.key) {
          r.team = !!a.ticket
          r.full =
            !r.team &&
            (a.target ? !!state.channels.find((c) => c.im === a.target)?.full : !a.write && (a.full ?? true))
        }
        r.updated = Date.now()
        histories[key].answer = body
        state.rows.sort((a, b) => b.updated - a.updated)
        return { key }
      }
      case 'stop':
        if (row) {
          row.state = '已停止'
          row.active = row.live = false
          histories[row.key].progress = []
        }
        break
      case 'handoff':
        if (row) {
          const key = add(
            a.im,
            state.rows.length + 1,
            paths.indexOf(row.path),
            0,
            row.title,
            '接续上次会话',
            histories[row.key].answer
          )
          return { key, note }
        }
        break
      case 'resolve':
        state.tickets.find((t) => t.id === a.ticket)!.state = '已结束'
        break
      case 'publish': {
        let ticket = state.tickets.find((t) => t.id === a.ticket)
        if (!ticket) {
          ticket = {
            id: state.tickets.length + 10,
            room: a.room,
            summary: a.text.slice(0, 25),
            task: a.key,
            state: '已分享',
            updated: Date.now(),
            posts: []
          }
          state.tickets.unshift(ticket)
        }
        ticket.state = '已分享'
        ticket.posts.push({ kind: '桌面分享', body: a.text, ts: Date.now() })
        break
      }
      case 'plan':
        return { route: 'migrate', assisted: true }
      case 'import':
        return { legacy: { app: 'demo-' + a.im, paths: paths.slice(0, a.im === 'feishu' ? 2 : 1) } }
      case 'migrate':
      case 'migrateAll':
        for (const c of state.channels) {
          if (a.op === 'migrate' && a.im !== c.im) continue
          Object.assign(c, {
            app: '演示账号',
            enabled: true,
            paired: true,
            status: '在线',
            full: a.op === 'migrate' ? (a.full ?? true) : true,
            paths: a.op === 'migrate' ? a.paths : paths.slice(0, c.im === 'feishu' ? 2 : 1)
          })
        }
        break
      case 'guide':
        return { note: '示例数据，可试用任务接续和群分享。刷新页面可重置。' }
      case 'disconnect':
      case 'reconnect':
      case 'forget': {
        const c = state.channels.find((c) => c.im === a.im)!
        c.enabled = a.op === 'reconnect'
        c.status = c.enabled ? '在线' : '已暂停'
        if (a.op === 'forget') {
          c.paired = false
          c.app = ''
          c.status = '未配置'
        }
        break
      }
      case 'startup':
        state.startup = a.value
        break
      case 'folder': {
        const p = '/Demo/项目' + (paths.length + 1)
        paths.push(p)
        return { key: p, note }
      }
      case 'remove':
        paths.splice(paths.indexOf(a.path), 1)
        break
      case 'removeRoom':
        state.rooms = state.rooms.filter((r) => r.id !== a.room)
        state.tickets = state.tickets.filter((t) => t.room !== a.room)
        break
      case 'invite':
        state.rooms.push({ id: state.rooms.length + 10, im: a.im, name: a.name })
        break
      case 'save':
        return { note: '演示页不会读取或保存凭据' }
    }
    return { note }
  }
}
createRoot(document.getElementById('root')!).render(<App api={api} demo />)
