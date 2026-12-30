import { memo, useEffect, useRef, useState, useMemo, Fragment, type ReactNode } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import {
  ArrowUp,
  ArrowUpRight,
  ArrowRight,
  Check,
  ChevronDown,
  ChevronRight,
  CircleCheck,
  CircleHelp,
  CirclePause,
  CircleAlert,
  Clock3,
  CalendarClock,
  Copy,
  Folder,
  Sparkles,
  FolderPlus,
  Inbox,
  Link2,
  LoaderCircle,
  LockKeyhole,
  MessageSquare,
  Monitor,
  Plus,
  Plug,
  RefreshCw,
  Search,
  Send,
  Share2,
  ShieldCheck,
  Square,
  SquareTerminal,
  Terminal,
  Trash2,
  Users,
  Waypoints,
  X,
  MessagesSquare,
  Smartphone,
  ListFilter,
  ArrowLeft,
  type LucideIcon
} from 'lucide-react'
import {
  names,
  defaultPersonalFull,
  type Action,
  type IM,
  type Origin,
  type Channel,
  type DesktopAPI,
  type Snapshot,
  type Conversation,
  type Row,
  type Report,
  type ReportDraft,
  type RequestItem
} from '../src/types'
import { LoginForm, Assistant, ProjectPicker, BotAccess } from './onboarding'
import { publicDraft } from './format'

type Tab = '任务' | '每日汇报' | '团队' | '连接'
type Perform = (a: Action) => ReturnType<DesktopAPI['perform']>
type DialogState =
  | { type: 'connect'; im: IM; full?: boolean }
  | { type: 'login'; next?: IM }
  | { type: 'assistant'; im: IM; direct?: 'migrate' | 'paste' | 'scan' }
  | { type: 'invite' }
  | { type: 'handoff'; row: Row }
  | { type: 'share'; row?: Row; ticket?: RequestItem; draft: string }
  | { type: 'accept'; ticket: RequestItem }
const base = (path: string) => path.split('/').at(-1) || path
const date = (ts: number) => new Date(ts).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
const time = (ts: number) =>
  new Date(ts).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
const when = (ts: number) =>
  Date.now() - ts < 45000
    ? '刚刚'
    : new Date(ts).toDateString() === new Date().toDateString()
      ? time(ts)
      : date(ts)
const empty: Conversation = { history: [], progress: [], answer: '' }
const originLabel = (origin: string) => names[origin as Origin] || 'Codex'
function Logo() {
  return (
    <i className="logo">
      <Waypoints size={22} strokeWidth={2.2} />
    </i>
  )
}
function OriginIcon({ from, size = 15 }: { from: Origin; size?: number }) {
  const Icon = from === 'desktop' ? Monitor : from === 'feishu' ? Send : MessagesSquare
  return <Icon size={size} className={'source ' + from} />
}
function Status({ value }: { value: string }) {
  const live = ['运行中', '进行中', '处理中', '压缩中', '连接中', '检测中', '正在重连'].includes(value)
  const ok = ['已完成', '在线', '已登录', '已分享', '已配对'].includes(value)
  const warn = ['待处理', '待跟进', '待确认', '已接收', '需要登录', '未找到 Codex'].includes(value)
  const fail = /失败|中断|未确认|断开|占用/.test(value)
  const Icon = live ? LoaderCircle : ok ? CircleCheck : warn ? Clock3 : fail ? CircleAlert : CirclePause
  return (
    <span className={'status ' + (live ? 'live' : ok ? 'ok' : warn ? 'warn' : fail ? 'fail' : '')}>
      <Icon size={14} className={live ? 'spin' : ''} />
      {value}
    </span>
  )
}
function Toggle({ value, change, label }: { value: boolean; change: (v: boolean) => void; label: string }) {
  return (
    <button
      aria-label={label}
      role="switch"
      aria-checked={value}
      className={'toggle ' + (value ? 'on' : '')}
      onClick={() => change(!value)}
    >
      <i />
    </button>
  )
}
function Modal({ title, children, close }: { title: string; children: ReactNode; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const e = ref.current!
    e.showModal()
    return () => e.close()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        close()
      }}
      aria-label={title}
    >
      <div className="modal-head">
        <h2>{title}</h2>
        <button className="icon" aria-label="关闭" onClick={close}>
          <X size={18} />
        </button>
      </div>
      {children}
    </dialog>
  )
}
function Pick({
  value,
  change,
  children,
  label,
  icon: Icon
}: {
  value: string
  change: (v: string) => void
  children: ReactNode
  label: string
  icon?: LucideIcon
}) {
  return (
    <label className="pick">
      {Icon && <Icon size={15} />}
      <select aria-label={label} value={value} onChange={(e) => change(e.target.value)}>
        {children}
      </select>
      <ChevronDown size={13} />
    </label>
  )
}
function Projects({
  paths,
  project,
  change
}: {
  paths: string[]
  project: string
  change: (v: string) => void
}) {
  return (
    <Pick value={project} change={change} label="工作目录" icon={Folder}>
      <>
        {paths.map((path) => (
          <option key={path} value={path}>
            {paths.filter((p) => base(p) === base(path)).length > 1 ? path : base(path)}
          </option>
        ))}
      </>
    </Pick>
  )
}
const Answer = memo(function Answer({ body }: { body: string }) {
  return (
    <div className="answer">
      <Markdown
        remarkPlugins={[remarkGfm]}
        skipHtml
        components={{
          a: ({ children }) => <span className="link-text">{children}</span>,
          img: () => null,
          input: ({ checked }) => <span>{checked ? '☑ ' : '☐ '}</span>
        }}
      >
        {body}
      </Markdown>
    </div>
  )
})
function Filter({ value, change }: { value: string; change: (v: string) => void }) {
  return (
    <label className="filter" title="按来源筛选">
      <ListFilter size={18} />
      <select value={value} aria-label="来源筛选" onChange={(e) => change(e.target.value)}>
        <option value="">全部来源</option>
        {Object.entries(names).map(([id, n]) => (
          <option key={id} value={id}>
            {n}
          </option>
        ))}
      </select>
    </label>
  )
}
function PaneTitle({ children, action }: { children: ReactNode; action?: ReactNode }) {
  return (
    <div className="pane-title drag">
      <h2>{children}</h2>
      {action}
    </div>
  )
}
function ReportsPage({
  s,
  perform,
  connect,
  showTask,
  draft,
  edit,
  busy
}: {
  s: Snapshot
  perform: Perform
  connect: () => void
  showTask: (key: string) => void
  draft?: ReportDraft
  edit: (v?: ReportDraft) => void
  busy: boolean
}) {
  const [deleting, remove] = useState('')
  const fresh: ReportDraft = {
    path: s.projects[0] || '',
    im: 'feishu',
    time: '18:00',
    text: '总结今天完成的工作，列出还没解决的问题和明天的优先事项。'
  }
  const form = draft || fresh
  const path = s.projects.includes(form.path) ? form.path : s.projects[0] || ''
  const eligible = (c: Channel) => c.paired && c.paths.includes(path)
  const target =
    s.channels.find((c) => c.im === form.im && eligible(c)) ||
    (!draft ? s.channels.find(eligible) : undefined)
  const current = { ...form, path, im: target?.im || form.im }
  const change = (delta: Partial<ReportDraft>) => edit({ ...current, ...delta })
  const editing = !!draft || !s.reports.length
  const save = async () => {
    const r = await perform({ op: 'saveReport', draft: current })
    if (!r.error) edit()
  }
  const add = async () => {
    const r = await perform({ op: 'folder' })
    if (r.key) change({ path: r.key })
  }
  return (
    <main className="settings scroll">
      <div className="settings-body reports">
        <div className="drag settings-title">
          <h1>每日汇报</h1>
          {!editing && (
            <button
              className="primary"
              onClick={() => {
                remove('')
                edit(current)
              }}
            >
              <Plus size={16} />
              新建汇报
            </button>
          )}
        </div>
        <p className="hint">Codex 每天只读检查所选工作区，将汇报发到你的机器人私聊。</p>
        {editing && (
          <>
            <h3>
              {draft?.id ? '编辑计划' : '新建计划'}
              <button onClick={add}>
                <FolderPlus size={15} />
                添加项目
              </button>
            </h3>
            <section className="group report-form">
              <div className="report-fields">
                <div className="field">
                  工作区
                  {path ? (
                    <Projects paths={s.projects} project={path} change={(v) => change({ path: v })} />
                  ) : (
                    <button className="outline" onClick={add}>
                      选择本地文件夹
                    </button>
                  )}
                </div>
                <label className="field">
                  每天发送时间
                  <input
                    type="time"
                    aria-label="每天发送时间"
                    required
                    value={form.time}
                    onChange={(e) => change({ time: e.target.value })}
                  />
                </label>
              </div>
              <label className="field">
                汇报内容
                <textarea
                  rows={4}
                  value={form.text}
                  maxLength={2000}
                  placeholder="例如，按模块整理今天的改动、测试结果和待办事项。"
                  onChange={(e) => change({ text: e.target.value })}
                />
              </label>
              <div className="field">通知平台</div>
              <div className="destinations" role="radiogroup" aria-label="通知平台">
                {s.channels.map((c) => (
                  <label key={c.im} className={target === c ? 'selected' : ''}>
                    <input
                      type="radio"
                      name="platform"
                      aria-label={names[c.im]}
                      checked={target === c}
                      disabled={!eligible(c)}
                      onChange={() => change({ im: c.im })}
                    />
                    <OriginIcon from={c.im} size={18} />
                    <span>
                      {names[c.im]}
                      <small>
                        {!c.paired
                          ? '未配对'
                          : !eligible(c)
                            ? '未授权工作区'
                            : c.status === '在线'
                              ? '个人私聊'
                              : c.status}
                      </small>
                    </span>
                  </label>
                ))}
              </div>
              {!s.channels.every(eligible) && (
                <p className="hint">
                  只可选择已配对并授权此项目的机器人。
                  <button className="subtle" onClick={connect}>
                    管理连接 <ArrowUpRight size={14} />
                  </button>
                </p>
              )}
              <div className="report-actions">
                {draft && <button onClick={() => edit()}>{s.reports.length ? '取消' : '重置'}</button>}
                <button
                  className="outline"
                  disabled={busy || !path || !form.text.trim() || s.login !== '已登录'}
                  onClick={() => {
                    edit(current)
                    void perform({ op: 'previewReport', path, text: form.text })
                  }}
                >
                  仅在桌面试跑
                </button>
                <button
                  className="primary"
                  disabled={busy || !path || !form.time || !form.text.trim() || !target}
                  onClick={save}
                >
                  保存并启用
                </button>
              </div>
            </section>
          </>
        )}
        {!!s.reports.length && (
          <>
            <h3>汇报计划 · {s.reports.length}</h3>
            {s.reports.map((p) => (
              <section className="group plan" key={p.id}>
                <div className="setting">
                  <i className="square">
                    <Clock3 size={19} />
                  </i>
                  <div>
                    <strong>每天 {p.time}</strong>
                    <span title={p.path}>{base(p.path)}</span>
                    <small>
                      {names[p.im]}私聊　·　{p.enabled ? '已启用' : '已暂停'}
                    </small>
                  </div>
                  <Toggle
                    value={p.enabled}
                    label={'启用 ' + base(p.path) + ' ' + p.time}
                    change={(value) => perform({ op: 'toggleReport', id: p.id, value })}
                  />
                </div>
                <p>{p.text}</p>
                <div className="plan-footer">
                  <span className={/未|失败|变更/.test(p.status) ? 'danger' : 'muted'}>
                    {p.status ? (p.lastDay ? p.lastDay + ' · ' : '') + p.status : '尚未运行'}
                  </span>
                  {p.task && s.rows.some((r) => r.key === p.task) && (
                    <button className="subtle" onClick={() => showTask(p.task)}>
                      查看任务
                    </button>
                  )}
                  <div />
                  {deleting === p.id ? (
                    <>
                      <button onClick={() => remove('')}>取消</button>
                      <button className="danger" onClick={() => perform({ op: 'removeReport', id: p.id })}>
                        确认删除
                      </button>
                    </>
                  ) : (
                    <>
                      <button
                        disabled={!!draft}
                        onClick={() => edit({ id: p.id, path: p.path, im: p.im, time: p.time, text: p.text })}
                      >
                        编辑
                      </button>
                      <button
                        className="icon"
                        disabled={!!draft}
                        aria-label="删除汇报"
                        onClick={() => remove(p.id)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </>
                  )}
                </div>
              </section>
            ))}
          </>
        )}
        <div className="report-note">
          <Clock3 size={15} />
          <p>
            按 Mac
            本地时间开始生成，完成后发送。每条计划每天最多发送一次。请保持应用运行，关闭窗口不影响汇报。当天错过的计划会在唤醒或重新上线后补跑。
          </p>
        </div>
      </div>
    </main>
  )
}

export function App({ api, demo = false }: { api: DesktopAPI; demo?: boolean }) {
  const [state, set] = useState<Snapshot>(),
    [tab, switchTab] = useState<Tab>(
      demo && location.hash === '#setup' ? '连接' : demo && location.hash === '#reports' ? '每日汇报' : '任务'
    )
  const [draft, edit] = useState<ReportDraft>()
  const [current, select] = useState(''),
    [chosen, choose] = useState(0),
    [path, setPath] = useState('')
  const [query, search] = useState(''),
    [filter, filterBy] = useState(''),
    [live, onlyLive] = useState(false)
  const [dialog, open] = useState<DialogState>(),
    [notice, tell] = useState(''),
    [conversation, update] = useState(empty)
  const [busy, lock] = useState(false),
    [fresh, compose] = useState(false),
    [expanded, expand] = useState(false)
  const toast = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const locked = useRef(false)
  const pop = (s: string) => {
    tell(s)
    clearTimeout(toast.current)
    toast.current = setTimeout(() => tell(''), 5000)
  }
  useEffect(() => {
    let running = true,
      seq = 0
    const refresh = async () => {
      const n = ++seq
      const value = await api.snapshot()
      if (running && seq === n) set(value)
    }
    void refresh()
    const stop = api.watch(refresh)
    return () => {
      running = false
      stop()
    }
  }, [api])
  const rows = useMemo(
    () =>
      state?.rows.filter(
        (t) =>
          (!filter || t.from === filter) &&
          (!live || t.live) &&
          (!path || t.path === path) &&
          (t.title + ' ' + t.project + ' #' + t.id).toLowerCase().includes(query.trim().toLowerCase())
      ) || [],
    [state, path, query, filter, live]
  )
  const row = fresh ? undefined : rows.find((r) => r.key === current) || rows[0]
  const ticket = state?.tickets.find((t) => t.id === chosen) || state?.tickets[0]
  const activeKey = tab === '任务' ? row?.key : undefined
  const [pageSize, resizeHistory] = useState(12)
  const revision = row?.live ? state : row?.updated
  useEffect(() => {
    if (activeKey && current !== activeKey) select(activeKey)
  }, [activeKey, current])
  useEffect(() => {
    let valid = true
    if (activeKey)
      void api.history(activeKey, pageSize).then((v) => {
        if (valid) update(v)
      })
    else update(empty)
    return () => {
      valid = false
    }
  }, [api, activeKey, revision, pageSize])
  useEffect(() => {
    resizeHistory(12)
    update(empty)
  }, [activeKey])
  function showTask(key: string) {
    select(key)
    compose(!key)
    filterBy('')
    onlyLive(false)
    search('')
    setPath('')
    switchTab('任务')
    expand(true)
  }
  function page(t: Tab) {
    switchTab(t)
    expand(false)
    if (t === '任务') {
      compose(false)
      setPath('')
      onlyLive(false)
      filterBy('')
      search('')
    }
  }
  useEffect(() => {
    const handle = (e: KeyboardEvent) => {
      if (e.key === 'n' && (e.metaKey || e.ctrlKey) && !dialog) {
        e.preventDefault()
        showTask('')
      }
      if (e.key === 'Escape' && !dialog) {
        expand(false)
        if (fresh) compose(false)
      }
    }
    window.addEventListener('keydown', handle)
    return () => window.removeEventListener('keydown', handle)
  }, [dialog, fresh])
  if (!state)
    return (
      <div className="loading">
        <Logo />
        正在打开工作台…
      </div>
    )
  const s = state
  const perform: Perform = async (a) => {
    if (locked.current) return { error: '请稍等' }
    lock(true)
    locked.current = true
    try {
      const result = await api.perform(a)
      if (result.note || result.error) pop(result.note || result.error!)
      if (!result.error) {
        const snapshot = await api.snapshot()
        set(snapshot)
        if (result.key && a.op !== 'folder') showTask(result.key)
      }
      return result
    } catch {
      pop('未完成操作，请重试。')
      return { error: '请重试' }
    } finally {
      locked.current = false
      lock(false)
    }
  }
  const add = async () => {
    const result = await perform({ op: 'folder' })
    if (result.key) {
      showTask('')
      setPath(result.key)
    }
  }
  const pending = s.tickets.filter((t) => t.state === '待处理').length
  const nLive = s.rows.filter((t) => t.live).length
  const nav = (name: Tab, Icon: LucideIcon, count = 0) => (
    <button
      key={name}
      onClick={() => page(name)}
      className={'nav ' + (tab === name && (name !== '任务' || !path) ? 'selected' : '')}
    >
      <Icon size={18} />
      {name}
      {count > 0 && <b>{count}</b>}
    </button>
  )
  const roomName = (id: number) => s.rooms.find((r) => r.id === id)?.name || '团队群'
  const linked = row && s.tickets.find((t) => t.task === row.key)
  const share = (ticket?: RequestItem) => {
    if (!s.rooms.length) {
      open({ type: 'invite' })
      return
    }
    const match = ticket ? s.rows.find((r) => r.key === ticket.task) : row
    if (!match) return open({ type: 'share', ticket, draft: '' })
    void api.history(match.key).then((c) =>
      open({
        type: 'share',
        row: match,
        ticket,
        draft: publicDraft(match.state === '已完成' ? c.answer : '')
      })
    )
  }
  return (
    <div
      data-dirty={!!draft}
      className={
        'shell ' +
        (demo ? 'demo ' : '') +
        (expanded ? 'show-detail ' : '') +
        (tab === '连接' || tab === '每日汇报' ? 'connections' : '') +
        (tab === '任务' && !s.rows.length ? ' first-run' : '')
      }
    >
      <aside>
        <div className="cap drag">
          {demo && (
            <span className="lights">
              <b />
              <b />
              <b />
            </span>
          )}
        </div>
        <div className="brand drag">
          <Logo />
          <strong>Codex Remote</strong>
        </div>
        <button className="primary new" onClick={() => showTask('')}>
          <Plus size={18} />
          新建任务<kbd>⌘ N</kbd>
        </button>
        <nav>
          {nav('任务', Inbox, nLive)}
          {nav('团队', Users, pending)}
          {nav('每日汇报', CalendarClock)}
          {nav('连接', Plug)}
        </nav>
        <div className="folders">
          <div className="caption">
            项目
            <button onClick={add} aria-label="添加项目" className="icon">
              <Plus size={16} />
            </button>
          </div>
          {s.projects.map((p) => (
            <button
              key={p}
              title={p}
              className={'nav project ' + (path === p && tab === '任务' ? 'selected' : '')}
              onClick={() => {
                page('任务')
                setPath(p)
                select('')
              }}
            >
              <Folder size={16} />
              <span>{base(p)}</span>
            </button>
          ))}
        </div>
        <div className="sidebar-bottom">
          <button className="service" onClick={() => page('连接')}>
            <i className={s.login === '已登录' ? 'online' : ''} />
            Codex {s.login}
            <ChevronRight size={14} />
          </button>
          <button className="guide" onClick={() => perform({ op: 'guide' })}>
            <CircleHelp size={15} />
            {demo ? '演示说明' : '使用说明'}
            <small>{demo ? '离线演示' : '2.2.0'}</small>
          </button>
        </div>
      </aside>
      {tab === '任务' && (
        <>
          <section className="list">
            <PaneTitle action={<Filter value={filter} change={filterBy} />}>
              {path ? base(path) : filter ? originLabel(filter) : '任务'}
            </PaneTitle>
            <label className="search">
              <Search size={15} />
              <input placeholder="搜索任务或项目" value={query} onChange={(e) => search(e.target.value)} />
              {query && (
                <button aria-label="清空搜索" onClick={() => search('')}>
                  <X size={14} />
                </button>
              )}
            </label>
            <div className="segments">
              <button className={!live ? 'on' : ''} onClick={() => onlyLive(false)}>
                全部
              </button>
              <button className={live ? 'on' : ''} onClick={() => onlyLive(true)}>
                进行中 {nLive || ''}
              </button>
            </div>
            <div className="scroll rows">
              {rows.map((t) => (
                <button
                  key={t.key}
                  className={'row ' + (t.key === row?.key ? 'highlight' : '')}
                  onClick={() => {
                    select(t.key)
                    compose(false)
                    expand(true)
                  }}
                >
                  <div>
                    <OriginIcon from={t.from} />
                    <span>{originLabel(t.from)}</span>
                    <time>{when(t.updated)}</time>
                  </div>
                  <strong>{t.title}</strong>
                  <div>
                    <Status value={t.state} />
                    <i>·</i>
                    <span>{t.project}</span>
                  </div>
                </button>
              ))}
              {!rows.length && (
                <div className="quiet">
                  <Inbox size={23} />
                  {query || filter || path ? '没有匹配的任务' : live ? '暂无进行中的任务' : '暂无任务'}
                </div>
              )}
            </div>
          </section>
          <main>
            <button className="back icon" aria-label="返回列表" onClick={() => expand(false)}>
              <ArrowLeft size={18} />
            </button>
            {!s.projects.length ? (
              <div className="center">
                <i className="large">
                  <FolderPlus />
                </i>
                <h1>从一个项目开始</h1>
                <p>
                  选择 Codex 工作的文件夹。默认完全控制，
                  <br />
                  可联网并读写项目以外的文件。
                </p>
                {s.login !== '已登录' && s.login !== '检测中' ? (
                  <button className="primary" onClick={() => open({ type: 'login' })}>
                    登录 Codex <ArrowRight size={15} />
                  </button>
                ) : (
                  <button className="primary" onClick={add}>
                    <Plus size={17} />
                    添加项目
                  </button>
                )}
                <button className="subtle" onClick={() => page('连接')}>
                  连接飞书或企业微信 <ArrowRight size={14} />
                </button>
              </div>
            ) : row ? (
              <Thread
                key={row.key}
                row={row}
                c={conversation}
                earlier={() => resizeHistory((n) => Math.min(60, n + 12))}
                report={s.reports.find((p) => p.task === row.key)}
                busy={busy}
                perform={perform}
                team={linked ? roomName(linked.room) : ''}
                handoff={() => open({ type: 'handoff', row })}
                share={() => share(linked)}
              />
            ) : (
              <div className="center create">
                <i className="large">
                  <Terminal />
                </i>
                <h1>有什么要交给 Codex？</h1>
                <Composer
                  key={path}
                  channels={s.channels}
                  paths={s.projects}
                  initial={path || s.projects[0]}
                  busy={busy}
                  perform={perform}
                />
                <p>
                  <LockKeyhole size={14} />
                  仅自己可见，群分享前可以编辑内容。
                </p>
              </div>
            )}
          </main>
        </>
      )}
      {tab === '团队' && (
        <>
          <section className="list">
            <PaneTitle
              action={
                <button className="icon" onClick={() => open({ type: 'invite' })} aria-label="绑定群">
                  <Plus size={18} />
                </button>
              }
            >
              团队
            </PaneTitle>
            <div className="scroll rows">
              {s.tickets.map((t) => (
                <button
                  key={t.id}
                  className={'row ' + (ticket?.id === t.id ? 'highlight' : '')}
                  onClick={() => {
                    choose(t.id)
                    expand(true)
                  }}
                >
                  <div>
                    <Users size={14} />
                    <span>{roomName(t.room)}</span>
                    <time>{when(t.updated)}</time>
                  </div>
                  <strong>{t.summary}</strong>
                  <div>
                    <Status value={t.state} />
                    <i>·</i>#{t.id}
                    {t.posts.at(-1)?.kind === '群反馈' && <b className="feedback">群反馈</b>}
                  </div>
                </button>
              ))}
              {!s.tickets.length && (
                <div className="quiet">
                  <Users size={23} />
                  暂无群需求
                </div>
              )}
            </div>
          </section>
          <main>
            <button className="back icon" aria-label="返回列表" onClick={() => expand(false)}>
              <ArrowLeft size={18} />
            </button>
            {ticket ? (
              <>
                <header className="detail-head drag">
                  <div>
                    <h2>
                      #{ticket.id} {ticket.summary}
                    </h2>
                    <div className="info">
                      <Users size={14} />
                      {roomName(ticket.room)}
                      <Status value={ticket.state} />
                    </div>
                  </div>
                  {ticket.state !== '已结束' && (
                    <button
                      className="outline"
                      onClick={() => perform({ op: 'resolve', room: ticket.room, ticket: ticket.id })}
                    >
                      <Check size={16} />
                      结束
                    </button>
                  )}
                </header>
                <div className="scroll stream teamlog">
                  {ticket.posts.map((p, i) => (
                    <article key={i}>
                      <div className="entry-title">
                        <i className="mini">
                          <MessageSquare size={15} />
                        </i>
                        {p.kind}
                        <time>
                          {date(p.ts)} {time(p.ts)}
                        </time>
                      </div>
                      <p className="pre">{p.body}</p>
                    </article>
                  ))}
                  {!ticket.posts.length && <p className="muted">未收到分享回执，请在群里确认是否送达。</p>}
                </div>
                <div className="toolbar">
                  {ticket.task && s.rows.some((r) => r.key === ticket.task) && (
                    <button className="outline" onClick={() => showTask(ticket.task)}>
                      查看任务
                      <ArrowUpRight size={15} />
                    </button>
                  )}
                  {ticket.state === '待处理' && (
                    <button className="primary" onClick={() => open({ type: 'accept', ticket })}>
                      确认需求
                      <ArrowRight size={15} />
                    </button>
                  )}
                  <button className={ticket.task ? 'primary' : 'outline'} onClick={() => share(ticket)}>
                    <Share2 size={15} />
                    回复群聊
                  </button>
                </div>
              </>
            ) : (
              <div className="center">
                <i className="large">
                  <Users />
                </i>
                <h1>{s.rooms.length ? '等待群里的第一条需求' : '把团队需求接到桌面'}</h1>
                <p>
                  在已绑定的群里 @机器人 发送「提交 需求内容」。
                  <br />
                  由你确认后执行，只分享你选中的文字。
                </p>
                <button
                  className="primary"
                  onClick={() => (s.rooms.length ? page('连接') : open({ type: 'invite' }))}
                >
                  <Link2 size={16} />
                  {s.rooms.length ? '管理群连接' : '绑定团队群'}
                </button>
              </div>
            )}
          </main>
        </>
      )}
      {tab === '每日汇报' && (
        <ReportsPage
          s={s}
          perform={perform}
          connect={() => page('连接')}
          showTask={showTask}
          draft={draft}
          edit={edit}
          busy={busy}
        />
      )}
      {tab === '连接' && <Connections state={s} perform={perform} open={open} add={add} />}
      {dialog?.type === 'login' ? (
        <Modal
          title={s.login === '已登录' ? '管理 Codex 登录' : '登录 Codex'}
          close={() => {
            if (busy) void api.perform({ op: 'cancelLogin' })
            open(undefined)
          }}
        >
          <LoginForm
            demo={demo}
            state={s}
            busy={busy}
            perform={perform}
            close={() => {
              if (busy) void api.perform({ op: 'cancelLogin' })
              open(undefined)
            }}
            success={() => open(dialog.next ? { type: 'assistant', im: dialog.next } : undefined)}
          />
        </Modal>
      ) : dialog?.type === 'assistant' ? (
        <Modal
          title={'连接' + names[dialog.im]}
          close={() => {
            void api.perform({ op: 'cancelScan' })
            open(undefined)
          }}
        >
          <Assistant
            direct={dialog.direct}
            demo={demo}
            im={dialog.im}
            state={s}
            busy={busy}
            perform={perform}
            close={() => {
              void api.perform({ op: 'cancelScan' })
              open(undefined)
            }}
            manual={(full) => {
              void api.perform({ op: 'cancelScan' })
              open({ type: 'connect', im: dialog.im, full })
            }}
          />
        </Modal>
      ) : (
        dialog && (
          <Dialogs
            data={dialog}
            state={s}
            perform={perform}
            busy={busy}
            close={() => open(undefined)}
            connect={() => {
              open(undefined)
              page('连接')
            }}
          />
        )
      )}
      {(notice || s.error) && !dialog && (
        <div className="toast" role="status" onClick={() => tell('')}>
          {notice || s.error}
        </div>
      )}
    </div>
  )
}
type ComposerProps = {
  row?: Row
  channels?: Channel[]
  paths: string[]
  initial: string
  busy: boolean
  perform: Perform
}
function Composer({ row, channels = [], paths, initial, busy, perform }: ComposerProps) {
  const [value, set] = useState(''),
    [permission, allow] = useState(!row && defaultPersonalFull ? 'full' : 'read'),
    [project, choose] = useState(initial)
  const [target, to] = useState('')
  useEffect(() => {
    choose(initial)
  }, [initial])
  const path = paths.includes(project) ? project : paths[0]
  const paired = channels.filter((c) => c.paired && c.status === '在线' && c.paths.includes(path))
  const dest = paired.find((c) => c.im === target)
  const canChooseFull = !row && !dest
  const full = canChooseFull ? permission === 'full' : !!(row?.full || dest?.full)
  const write = !full && !row?.team && permission === 'write'
  const submit = async () => {
    if (!value.trim() || busy || !path) return
    const r = await perform({
      op: 'send',
      text: value.trim(),
      write,
      full,
      path,
      target: dest?.im,
      key: row?.key || ''
    })
    if (!r.error) {
      set('')
      allow(!row && defaultPersonalFull ? 'full' : 'read')
    }
  }
  return (
    <div className="composer">
      <textarea
        aria-label="任务内容"
        rows={row ? 2 : 4}
        maxLength={12000}
        placeholder={row?.active ? '补充要求…' : row ? '继续这条会话…' : '描述你想完成的任务…'}
        value={value}
        onChange={(e) => set(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing && !e.shiftKey && !e.altKey) {
            e.preventDefault()
            void submit()
          }
        }}
      />
      <div className="composer-bar">
        {!row && (
          <Projects
            paths={paths}
            project={path}
            change={(v) => {
              choose(v)
              to('')
            }}
          />
        )}
        {!row && paired.length > 0 && (
          <Pick label="回复位置" value={dest?.im || ''} icon={dest ? Smartphone : Monitor} change={to}>
            <option value="">仅桌面</option>
            {paired.map((c) => (
              <option key={c.im} value={c.im}>
                {names[c.im]}私聊
              </option>
            ))}
          </Pick>
        )}
        {row?.team || row?.active || (!canChooseFull && full) ? (
          <span className="write" title={full ? '允许联网并读写项目外文件' : undefined}>
            {full || row?.write ? <ShieldCheck size={14} /> : <LockKeyhole size={14} />}
            {full ? '完全控制' : row?.write ? '本轮可写' : '只读'}
          </span>
        ) : (
          <Pick
            value={full ? 'full' : write ? 'write' : 'read'}
            label="权限"
            icon={full || write ? ShieldCheck : LockKeyhole}
            change={allow}
          >
            {canChooseFull && <option value="full">完全控制</option>}
            <option value="read">只读</option>
            <option value="write">本轮可写</option>
          </Pick>
        )}
        {row?.active && (
          <button className="stop" onClick={() => perform({ op: 'stop', key: row.key })}>
            <Square size={11} fill="currentColor" />
            停止
          </button>
        )}
        <button
          className="submit"
          title="发送 · Enter，Shift + Enter 换行"
          aria-label="发送"
          disabled={!value.trim() || busy || !path}
          onClick={submit}
        >
          {busy ? <LoaderCircle className="spin" size={18} /> : <ArrowUp size={19} />}
        </button>
      </div>
      {!row && full && <small className="permission-note">允许联网、执行命令和读写项目外文件</small>}
    </div>
  )
}
function Thread({
  earlier,
  report,
  row,
  c,
  busy,
  perform,
  share,
  handoff,
  team
}: {
  earlier: () => void
  report?: Report
  row: Row
  c: Conversation
  busy: boolean
  perform: Perform
  share: () => void
  handoff: () => void
  team: string
}) {
  const log = useRef<HTMLDivElement>(null)
  const scroll = useRef(true)
  useEffect(() => {
    if (log.current && scroll.current) log.current.scrollTop = log.current.scrollHeight
  }, [c.history.at(-1)?.id, c.progress.join('')])
  return (
    <>
      <header className="detail-head drag">
        <div>
          <h2 title={row.title}>{row.title}</h2>
          <div className="info">
            <OriginIcon from={row.from} />
            {originLabel(row.from)} #{row.id}
            <i>·</i>
            <span title={row.path}>{row.project}</span>
            <Status value={row.state} />
          </div>
        </div>
        <div className="actions">
          <button
            title="在 Mac 终端打开会话"
            aria-label="打开终端"
            className="icon"
            onClick={() => perform({ op: 'terminal', key: row.key })}
          >
            <SquareTerminal size={18} />
          </button>
          {row.state === '已完成' && (
            <button className="icon" title="接到另一端的私聊" aria-label="手机接续" onClick={handoff}>
              <Smartphone size={18} />
            </button>
          )}
          <button className="outline" onClick={share}>
            <Share2 size={15} />
            分享
          </button>
        </div>
      </header>
      <div
        ref={log}
        onScroll={(e) => {
          const el = e.currentTarget
          scroll.current = el.scrollHeight - el.clientHeight - el.scrollTop < 90
        }}
        className="scroll stream"
      >
        {c.earlier && (
          <button className="earlier subtle" onClick={earlier}>
            加载更早的消息
          </button>
        )}
        {c.history.map((e) => (
          <article key={e.id} className={'entry ' + e.role}>
            {e.role === 'notice' ? (
              <p className="notice">{e.body}</p>
            ) : e.role === 'user' ? (
              <>
                <div className="bubble">{e.body}</div>
                <div className="from">
                  {originLabel(e.source)} · {time(e.ts)}
                </div>
              </>
            ) : (
              <>
                <div className="entry-title">
                  <Logo />
                  Codex<time>{time(e.ts)}</time>
                </div>
                <Answer body={e.body} />
              </>
            )}
          </article>
        ))}
        {row.live && (
          <article className="progress">
            <div className="entry-title">
              <Logo />
              Codex <time>{row.detail}</time>
            </div>
            <div className="steps">
              {c.progress.map((p, i) => (
                <p key={i}>{p}</p>
              ))}
            </div>
          </article>
        )}
        {!c.history.length && !row.live && <div className="quiet">在下面发送第一条消息</div>}
      </div>
      <div className="compose-box">
        <Composer paths={[row.path]} initial={row.path} row={row} busy={busy} perform={perform} />
        <div className="privacy">
          {report ? (
            <>
              <OriginIcon from={report.im} size={12} />
              每日汇报 · {names[report.im]}私聊 · {report.status}，后续回复仅在桌面可见
            </>
          ) : team ? (
            <>
              <Users size={12} />
              {team} 仅可查状态及已分享内容
            </>
          ) : row.from === 'desktop' ? (
            <>
              <LockKeyhole size={12} />
              仅自己可见
            </>
          ) : (
            <>
              <OriginIcon from={row.from} size={12} />
              回复同步至{originLabel(row.from)}私聊
            </>
          )}
        </div>
      </div>
    </>
  )
}
function Connections({
  state: s,
  perform,
  open,
  add
}: {
  state: Snapshot
  perform: Perform
  open: (d: DialogState) => void
  add: () => void
}) {
  return (
    <main className="settings scroll">
      <div className="settings-body">
        <div className="drag settings-title">
          <h1>连接</h1>
          <button className="outline" onClick={() => perform({ op: 'guide' })}>
            <CircleHelp size={15} />
            配置指南
          </button>
        </div>
        <h3>本机</h3>
        <section className="group">
          <div className="setting">
            <i className="square">
              <SquareTerminal size={19} />
            </i>
            <div>
              <strong>Codex</strong>
              <Status value={s.login} />
              <small>
                {s.login === '已登录'
                  ? (s.auth?.source || 'ChatGPT') + ' · ' + (s.auth?.custom ? '应用内登录' : '本机登录')
                  : s.auth?.detail}
              </small>
            </div>
            <button
              className={s.login === '已登录' ? 'outline' : 'primary'}
              disabled={s.login === '检测中'}
              onClick={() => open({ type: 'login' })}
            >
              {s.login === '已登录' ? '管理登录' : '登录 Codex'}
            </button>
            <button
              aria-label="检查登录"
              title="重新检测"
              className="icon"
              onClick={() => perform({ op: 'check' })}
            >
              <RefreshCw size={16} />
            </button>
          </div>
          <div className="setting">
            <div>
              任务开始时显示终端<small>默认在后台运行，随时可在任务中手动打开终端。</small>
            </div>
            <Toggle
              value={s.showTerminal}
              label="任务开始时显示终端"
              change={(value) => perform({ op: 'showTerminal', value })}
            />
          </div>
          <div className="setting">
            <div>登录 Mac 后启动</div>
            <Toggle
              value={s.startup}
              label="登录 Mac 后启动"
              change={(value) => perform({ op: 'startup', value })}
            />
          </div>
        </section>
        <h3>
          <span>个人机器人</span>
          {s.login === '已登录' && s.previous?.length === 2 && s.channels.every((c) => !c.app) && (
            <button onClick={() => perform({ op: 'migrateAll' })}>
              <Link2 size={15} />
              一起迁移
            </button>
          )}
        </h3>
        <section className="group">
          {s.channels.map((c) => (
            <Fragment key={c.im}>
              <div className="setting">
                <i className={'square ' + c.im}>
                  <OriginIcon from={c.im} size={19} />
                </i>
                <div>
                  <strong>{names[c.im]}</strong>
                  <Status value={c.status} />
                  {!c.app && (
                    <small>
                      {s.previous?.includes(c.im)
                        ? '发现旧版配置，可沿用私聊配对'
                        : c.im === 'feishu'
                          ? '扫码创建或使用已有应用'
                          : '识别智能机器人凭据'}
                    </small>
                  )}
                  {c.app && (
                    <small>
                      {c.error ||
                        (c.paired ? '已配对' : '尚未配对') +
                          ' · ' +
                          c.paths.map(base).join('、') +
                          (c.full ? ' · 完全控制' : ' · 受限')}
                    </small>
                  )}
                </div>
                {c.enabled && c.status === '在线' && !c.paired && (
                  <button className="outline" onClick={() => perform({ op: 'pair', im: c.im })}>
                    <Copy size={14} />
                    配对指令
                  </button>
                )}
                {c.app ? (
                  <button className="outline" onClick={() => open({ type: 'connect', im: c.im })}>
                    设置
                  </button>
                ) : (
                  <>
                    {s.login === '已登录' && (
                      <button
                        className="subtle direct-route"
                        onClick={() =>
                          open({
                            type: 'assistant',
                            im: c.im,
                            direct: s.previous?.includes(c.im)
                              ? 'migrate'
                              : c.im === 'feishu'
                                ? 'scan'
                                : 'paste'
                          })
                        }
                      >
                        {s.previous?.includes(c.im) ? '直接迁移' : c.im === 'feishu' ? '扫码' : '粘贴凭据'}
                      </button>
                    )}
                    <button
                      aria-label={'Codex 配置' + names[c.im]}
                      className="outline assisted"
                      disabled={s.login === '检测中'}
                      title="先验证登录，调用一次 Codex 选择接入方式，仅传入平台类型和有无旧配置。"
                      onClick={() =>
                        open(
                          s.login === '已登录'
                            ? { type: 'assistant', im: c.im }
                            : { type: 'login', next: c.im }
                        )
                      }
                    >
                      <Sparkles size={15} />
                      Codex 配置
                    </button>
                  </>
                )}
                {c.app && (
                  <Toggle
                    label={'启用' + names[c.im]}
                    value={c.enabled}
                    change={(on) => perform({ op: on ? 'reconnect' : 'disconnect', im: c.im })}
                  />
                )}
              </div>
              {c.candidate && (
                <div className="setting candidate">
                  <div>
                    确认「{c.candidate.label}」的群尾号是 {c.candidate.suffix}？
                  </div>
                  <button className="primary" onClick={() => perform({ op: 'confirmRoom', im: c.im })}>
                    确认绑定
                  </button>
                </div>
              )}
            </Fragment>
          ))}
        </section>
        <h3>
          团队群
          <button onClick={() => open({ type: 'invite' })}>
            <Plus size={15} />
            绑定群
          </button>
        </h3>
        <section className="group">
          {s.rooms.length ? (
            s.rooms.map((r) => (
              <div className="setting" key={r.id}>
                <OriginIcon from={r.im} />
                <div>
                  {r.name} <small>{names[r.im]} · 仅接收需求和反馈</small>
                </div>
                <button className="subtle" onClick={() => perform({ op: 'removeRoom', room: r.id })}>
                  解除绑定
                </button>
              </div>
            ))
          ) : (
            <div className="setting">
              <Users size={18} />
              <div>
                绑定后，群成员可提交需求、查进度和反馈。<small>群消息不会自动执行。</small>
              </div>
            </div>
          )}
        </section>
        <h3>
          项目
          <button onClick={add}>
            <Plus size={15} />
            添加项目
          </button>
        </h3>
        <section className="group">
          {s.projects.length ? (
            s.projects.map((p) => (
              <div className="setting" key={p}>
                <Folder size={17} />
                <div>
                  {base(p)}
                  <small>{p}</small>
                </div>
                <button
                  className="icon"
                  aria-label={'移除 ' + base(p)}
                  onClick={() => perform({ op: 'remove', path: p })}
                >
                  <Trash2 size={16} />
                </button>
              </div>
            ))
          ) : (
            <div className="setting muted">还没有添加项目</div>
          )}
        </section>
      </div>
    </main>
  )
}
type DProps = {
  state: Snapshot
  data: Exclude<DialogState, { type: 'login' | 'assistant' }>
  perform: Perform
  busy: boolean
  close: () => void
  connect: () => void
}
function Dialogs({ state: s, data: d, perform, busy, close, connect }: DProps) {
  const channels = s.channels.filter(
    (c) =>
      c.paired &&
      c.status === '在线' &&
      (d.type !== 'handoff' || (c.im !== d.row.from && c.paths.includes(d.row.path) && c.full === d.row.full))
  )
  const [im, platform] = useState<IM>(d.type === 'connect' ? d.im : channels[0]?.im || 'feishu')
  const config = s.channels.find((c) => c.im === im)!
  const [app, id] = useState(config.app),
    [secret, credential] = useState(''),
    [paths, assign] = useState(config.paths)
  const [full, access] = useState(d.type === 'connect' ? (d.full ?? config.full) : config.full),
    [error, report] = useState('')
  const [value, set] = useState(
    d.type === 'share' ? d.draft : d.type === 'accept' ? d.ticket.posts[0]?.body || d.ticket.summary : ''
  )
  const [path, choose] = useState(s.projects[0]),
    [room, dest] = useState(d.type === 'share' && d.ticket ? d.ticket.room : s.rooms[0]?.id)
  const run = async (a: Action) => {
    const r = await perform(a)
    if (r.error) report(r.error)
    else if (a.op === 'invite') connect()
    else close()
  }
  function form(
    title: string,
    contents: ReactNode,
    text: string,
    submit: () => void,
    disabled = false,
    secondary?: ReactNode
  ) {
    return (
      <Modal title={title} close={close}>
        {contents}
        {error && (
          <div role="alert" className="error">
            {error}
          </div>
        )}
        <div className="modal-actions">
          {secondary}
          <button className="outline" onClick={close}>
            取消
          </button>
          <button className="primary" disabled={disabled || busy} onClick={submit}>
            {text}
          </button>
        </div>
      </Modal>
    )
  }
  if (d.type === 'connect') {
    const fs = im === 'feishu',
      bot = fs ? 'App ID' : 'Bot ID'
    return form(
      '连接' + names[im],
      <>
        <p className="hint">
          {fs
            ? '使用飞书自建应用，开启机器人和长连接事件订阅。'
            : '使用企业微信智能机器人，选择 API 模式下的长连接。'}
          切换前先退出使用同一机器人的旧客户端。
        </p>
        <label className="field">
          {bot}
          <input
            placeholder={fs ? 'cli_…' : 'aib…'}
            value={app}
            onChange={(e) => id(e.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        </label>
        <label className="field">
          {fs ? 'App Secret' : 'Secret'}
          <input
            type="password"
            autoComplete="new-password"
            value={secret}
            placeholder={config.app && app === config.app ? '已保存，留空沿用' : '仅保存在本机'}
            onChange={(e) => credential(e.target.value)}
          />
        </label>
        <ProjectPicker
          projects={s.projects}
          paths={paths}
          assign={assign}
          perform={perform}
          report={report}
        />
        <BotAccess full={full} change={access} />
        {app !== config.app && config.app && (
          <p className="error">更换 ID 后需重新配对，旧会话将留在原数据文件中。</p>
        )}
      </>,
      '保存并连接',
      () => run({ op: 'save', im, paths, app, secret, full }),
      !paths.length || !app.trim() || (!secret && app !== config.app),
      config.app && (
        <button className="danger" onClick={() => run({ op: 'forget', im })}>
          解除配对
        </button>
      )
    )
  }
  if (d.type === 'accept')
    return form(
      '确认群需求',
      <>
        <p className="hint">检查并编辑下方内容。确认后将在本机只读执行，群里只能查询状态。</p>
        <textarea value={value} aria-label="确认任务内容" rows={6} onChange={(e) => set(e.target.value)} />
        {path ? <Projects paths={s.projects} project={path} change={choose} /> : <p>请先添加项目。</p>}
      </>,
      '开始执行',
      () =>
        run({
          op: 'send',
          room: d.ticket.room,
          ticket: d.ticket.id,
          key: '',
          path,
          text: value,
          write: false
        }),
      !value.trim() || !path
    )
  if (d.type === 'share') {
    const n = new TextEncoder().encode(value.trim()).length
    return form(
      '分享至群聊',
      <>
        <label className="field">
          接收群
          <Pick label="接收群" value={String(room)} change={(x) => dest(Number(x))} icon={Users}>
            {s.rooms
              .filter((r) => !d.ticket || d.ticket.room === r.id)
              .map((r) => (
                <option key={r.id} value={r.id}>
                  {names[r.im]} · {r.name}
                </option>
              ))}
          </Pick>
        </label>
        <label className="field">
          发送内容
          <textarea
            rows={8}
            value={value}
            onChange={(e) => set(e.target.value)}
            placeholder="写一条给团队的进展或回复…"
          />
        </label>
        <div className="hint">
          {n} / 1650 字节 · 只发送这里的文字和任务编号。请核对接收群、路径和敏感信息。
          {d.draft.endsWith('…') && '长回复已截短，请编辑。'}
        </div>
      </>,
      '确认发送',
      () =>
        run({
          op: 'publish',
          room,
          key: d.row?.key || d.ticket?.task || '',
          ticket: d.ticket?.id || 0,
          text: value
        }),
      !n || n > 1650 || !room
    )
  }
  const hand = d.type === 'handoff'
  const title = hand ? '手机接续' : '绑定团队群'
  if (!channels.length)
    return form(
      title,
      <p className="hint">
        {hand
          ? '需要另一台已配对、在线、授权同一项目且权限模式一致的机器人。'
          : '先在连接页完成个人机器人配对，再将机器人加入团队群。'}
      </p>,
      '去连接',
      connect
    )
  return form(
    title,
    <>
      <label className="field">
        {hand ? '目标私聊' : '群里的机器人'}
        <Pick value={im} change={(v) => platform(v as IM)} icon={Smartphone} label="选择平台">
          {channels.map((c) => (
            <option key={c.im} value={c.im}>
              {names[c.im]}
            </option>
          ))}
        </Pick>
      </label>
      {hand ? (
        <p className="hint">
          将「{d.row.title}」的上下文复制到{names[im]}
          个人会话并设为默认。发送接续提示后，你可以在手机继续。两端共用项目文件，后续对话分开保存。
        </p>
      ) : (
        <>
          <label className="field">
            群备注
            <input
              value={value}
              maxLength={32}
              placeholder="例如 研发小组"
              onChange={(e) => set(e.target.value)}
            />
          </label>
          <p className="hint">
            用本人已配对的账号，在目标群 @机器人 后粘贴指令。收到回执后，回到「连接」核对尾号并确认。
          </p>
        </>
      )}
    </>,
    hand ? '确认接续' : '复制群指令',
    () =>
      run(d.type === 'handoff' ? { op: 'handoff', im, key: d.row.key } : { op: 'invite', im, name: value }),
    !hand && !value.trim()
  )
}
