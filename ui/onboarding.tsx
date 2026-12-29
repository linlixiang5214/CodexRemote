import { useEffect, useState, useRef, type ReactNode } from 'react'
import {
  Check,
  ChevronRight,
  FolderOpen,
  KeyRound,
  ArrowUpRight,
  LockKeyhole,
  LoaderCircle,
  Plus,
  QrCode,
  Sparkles,
  SquareTerminal,
  FileKey2
} from 'lucide-react'
import {
  names,
  defaultPersonalFull,
  type IM,
  type DesktopAPI,
  type Snapshot,
  type LoginAction,
  type Route
} from '../src/types'

type Props = {
  state: Snapshot
  busy: boolean
  perform: DesktopAPI['perform']
  close: () => void
  demo: boolean
}
const errorLine = (error: string) =>
  error && (
    <p className="error" role="alert">
      {error}
    </p>
  )
const spin = <LoaderCircle className="spin" size={16} />
export function LoginForm({ state: s, busy, perform, close, demo, success }: Props & { success: () => void }) {
  const [value, update] = useState('')
  const [error, report] = useState('')
  const [kind, change] = useState('')
  const found = s.login !== '未找到 Codex'
  async function run(a: LoginAction) {
    if (busy) return
    report('')
    update('')
    change(a.kind)
    const r = await perform(a)
    change('')
    if (r.error) report(r.error)
    else if (!r.cancelled) success()
  }
  return (
    <>
      <p className="hint">
        {demo
          ? '离线演示，请勿输入真实凭据。'
          : !found
            ? '请先安装 Codex CLI，然后点击重新检测。'
            : s.login === '已登录'
              ? '正在使用' + (s.auth?.custom ? '应用内' : '本机') + '登录 · ' + (s.auth?.source || 'ChatGPT')
              : '可用已有的 ChatGPT 账号或 OpenAI API Key 登录。'}
      </p>
      {found && (
        <>
          <button
            disabled={busy || demo}
            className="primary wide"
            onClick={() => run({ op: 'login', kind: 'browser' })}
          >
            {kind === 'browser' ? spin : <ArrowUpRight size={17} />}
            {kind === 'browser' ? '请在浏览器完成授权…' : '使用 ChatGPT 登录'}
          </button>
          <div className="login-divider">或</div>
          <form
            onSubmit={(e) => {
              e.preventDefault()
              if (value.trim()) void run({ op: 'login', kind: 'key', key: value })
            }}
          >
            <label className="field">
              OpenAI API Key
              <span className="api-entry">
                <input
                  aria-label="OpenAI API Key"
                  type="password"
                  placeholder="sk-…"
                  value={value}
                  autoComplete="new-password"
                  spellCheck={false}
                  disabled={demo || busy}
                  onChange={(e) => update(e.target.value)}
                />
                <button type="submit" className="outline" disabled={demo || busy || !value.trim()}>
                  {kind === 'key' ? spin : <KeyRound size={15} />}验证并登录
                </button>
              </span>
            </label>
          </form>
          <div className="login-options">
            <button disabled={busy || demo} onClick={() => run({ op: 'login', kind: 'file' })}>
              <FileKey2 size={17} />
              导入 auth.json {kind === 'file' ? spin : <ChevronRight size={15} />}
            </button>
            <button disabled={busy || demo} onClick={() => run({ op: 'login', kind: 'local' })}>
              <SquareTerminal size={17} />
              {s.auth?.custom ? '切回本机 Codex 登录' : '检测本机 Codex 登录'}{' '}
              {kind === 'local' ? spin : <ChevronRight size={15} />}
            </button>
          </div>
          <p className="privacy">
            <LockKeyhole size={14} />{' '}
            只导入自己的文件。新凭据存放在应用专用目录，验证通过后生效。切换会替换应用内凭据，保留本机 Codex
            登录。
          </p>
        </>
      )}
      {!found && (
        <button className="primary wide" onClick={() => perform({ op: 'install' })}>
          查看安装方法 <ArrowUpRight size={16} />
        </button>
      )}
      {errorLine(error)}
      <div className="modal-actions">
        <button className="outline" onClick={close}>
          {busy ? '取消' : '关闭'}
        </button>
        {!found && (
          <button
            className="primary"
            onClick={async () => {
              const r = await perform({ op: 'check' })
              report(r.error || '')
            }}
          >
            重新检测
          </button>
        )}
      </div>
    </>
  )
}

export function ProjectPicker({
  projects,
  paths,
  assign,
  perform,
  report
}: {
  projects: string[]
  paths: string[]
  assign: (paths: string[]) => void
  perform: DesktopAPI['perform']
  report: (error: string) => void
}) {
  return (
    <>
      <div className="field">允许访问的项目（最多 3 个）</div>
      <div className="path-picker">
        {projects.map((p) => (
          <label key={p} title={p}>
            <input
              type="checkbox"
              checked={paths.includes(p)}
              disabled={!paths.includes(p) && paths.length >= 3}
              onChange={() => assign(paths.includes(p) ? paths.filter((x) => x !== p) : [...paths, p])}
            />
            {p.split('/').at(-1) || p}
          </label>
        ))}
        <button
          className="subtle"
          disabled={paths.length >= 3}
          onClick={async () => {
            const r = await perform({ op: 'folder' })
            if (r.error) report(r.error)
            if (r.key && paths.length < 3 && !paths.includes(r.key)) assign([...paths, r.key])
          }}
        >
          <Plus size={14} />
          添加项目
        </button>
      </div>
    </>
  )
}
export function BotAccess({
  full,
  change,
  disabled = false
}: {
  full: boolean
  change: (value: boolean) => void
  disabled?: boolean
}) {
  return (
    <>
      <label className="access">
        <input type="checkbox" checked={full} disabled={disabled} onChange={(e) => change(e.target.checked)} />
        个人私聊完全控制
      </label>
      <p className="access-help">
        {full ? '允许联网、执行命令和读写项目外文件。' : '默认只读，可单独确认本轮项目写入。'}群需求仍为只读。
      </p>
    </>
  )
}
type Ticket = { image: string; expires: number; wait: number }
export function Assistant({
  im,
  state: s,
  perform,
  close,
  busy,
  manual,
  demo,
  direct
}: Props & { im: IM; manual: (full: boolean) => void; direct?: Route }) {
  const [route, select] = useState<Route>()
  const [full, access] = useState<boolean>(defaultPersonalFull)
  const [error, report] = useState('')
  const [tip, advise] = useState('')
  const [assisted, setAssisted] = useState<boolean>()
  const [paths, assign] = useState(s.projects.length === 1 ? [...s.projects] : [])
  const [raw, setRaw] = useState('')
  const [ticket, display] = useState<Ticket>()
  const [oldPaths, setOldPaths] = useState<string[]>([])
  const [imported, setImported] = useState('')
  const alive = useRef(true)
  const fs = im === 'feishu'
  const startQR = async () => {
    const r = await perform({ op: 'scan', paths })
    if (!alive.current) return
    if (r.error) report(r.error)
    if (r.qr) {
      report('')
      display(r.qr)
    }
  }
  async function begin() {
    let chosen = direct
    if (!direct) {
      const r = await perform({ op: 'plan', im })
      if (!alive.current || r.cancelled) return
      if (r.error || !r.route) {
        report(r.error || '无法生成接入方案。')
        return
      }
      setAssisted(r.assisted)
      advise(r.tip || '')
      chosen = r.route
    }
    if (chosen === 'migrate') {
      const r = await perform({ op: 'import', im })
      if (!alive.current) return
      if (r.legacy) {
        setImported('…' + r.legacy.app.slice(-5))
        setOldPaths(r.legacy.paths)
        assign(r.legacy.paths)
      } else {
        report(r.error || '旧配置不可用。')
        chosen = fs ? 'scan' : 'paste'
      }
    }
    select(chosen)
    if (chosen === 'scan' && paths.length && !demo) await startQR()
  }
  useEffect(() => {
    alive.current = true
    void begin()
    return () => {
      alive.current = false
    }
  }, [])
  useEffect(() => {
    if (!ticket) return
    const timer = setTimeout(async () => {
      const r = await perform({ op: 'poll', full })
      if (!alive.current || r.cancelled) return
      if (r.error) {
        display(undefined)
        report(r.error)
      } else if (r.wait) display({ ...ticket, wait: r.wait })
      else close()
    }, ticket.wait + 100)
    return () => clearTimeout(timer)
  }, [ticket, full])
  const switchTo = (next: Route) => {
    report('')
    advise('')
    setRaw('')
    assign(s.projects.length === 1 ? s.projects : [])
    select(next)
  }
  const action = async () => {
    report('')
    if (route === 'scan') {
      await startQR()
      return
    }
    setRaw('')
    const r = await perform(
      route === 'migrate' ? { op: 'migrate', im, paths, full } : { op: 'paste', im, raw, paths, full }
    )
    if (r.error) report(r.error)
    else close()
  }
  let content: ReactNode
  if (ticket)
    content = (
      <div className="qr-panel">
        <img alt="飞书授权二维码" src={ticket.image} />
        <strong>用飞书扫一扫，确认创建个人机器人</strong>
        <small>有效至 {new Date(ticket.expires).toLocaleTimeString('zh-CN')} · 请勿转发</small>
        <p className="hint">授权后自动连接「{paths.map((p) => p.split('/').at(-1)).join('、')}」。</p>
        <BotAccess full={full} change={access} disabled={busy} />
        <button className="outline" onClick={close}>
          取消扫码
        </button>
      </div>
    )
  else if (!route)
    content = (
      <>
        {!error && <div className="thinking">{spin}正在核验登录并准备接入方案…</div>}
        {errorLine(error)}
        <div className="modal-actions">
          <button className="outline" onClick={close}>
            取消
          </button>
        </div>
      </>
    )
  else
    content = (
      <>
        {assisted !== undefined && (
          <div className="setup-caption">
            {assisted ? (
              <>
                <Sparkles size={14} />
                {demo ? 'Codex 配置演示' : tip || 'Codex 已检查接入方式'}
              </>
            ) : (
              <>
                <Check size={14} />
                已登录，使用本机配置向导
              </>
            )}
          </div>
        )}
        {route === 'migrate' ? (
          <>
            <div className="migration">
              <FolderOpen size={19} />
              <div>
                <strong>
                  发现本机{names[im]}机器人 {imported}
                </strong>
                <p>从钥匙串读取密钥，沿用原私聊配对。请先退出旧客户端。</p>
              </div>
            </div>
          </>
        ) : route === 'scan' ? (
          <p className="hint">选择项目后，用飞书扫码授权创建个人机器人。群权限可在接入后单独配置。</p>
        ) : (
          <>
            <p className="hint">
              {fs
                ? '已有飞书自建应用时，复制应用凭证。'
                : '在企业微信管理后台创建智能机器人，选择「API 模式 → 长连接」。'}
            </p>
            <button className="subtle portal" onClick={() => perform({ op: 'portal', im })}>
              打开{names[im]}管理后台 <ArrowUpRight size={14} />
            </button>
            <label className="field">
              一次粘贴 {fs ? 'App ID' : 'Bot ID'} 和 Secret
              <input
                type="password"
                disabled={demo}
                placeholder="支持两行、带标签或空格分隔"
                value={raw}
                spellCheck={false}
                autoComplete="new-password"
                onPaste={(e) => {
                  e.preventDefault()
                  setRaw(e.clipboardData.getData('text').replace(/[\r\n]/g, ' '))
                }}
                onChange={(e) => setRaw(e.target.value)}
              />
            </label>
          </>
        )}
        <ProjectPicker
          projects={route === 'migrate' ? [...new Set([...oldPaths, ...s.projects])] : s.projects}
          paths={paths}
          assign={assign}
          perform={perform}
          report={report}
        />
        <BotAccess full={full} change={access} disabled={busy} />
        <p className="privacy">
          <LockKeyhole size={14} /> 机器人密钥由本机处理，配置助手收不到密钥。
        </p>
        {errorLine(error)}
        <div className="modal-actions">
          <button disabled={busy} className="subtle" onClick={() => manual(full)}>
            分别填写
          </button>
          {fs && (
            <button
              disabled={busy}
              className="outline"
              onClick={() => {
                switchTo(route === 'scan' ? 'paste' : 'scan')
              }}
            >
              {route === 'scan' ? '已有凭据' : '扫码新建'}
            </button>
          )}
          {!fs && route === 'migrate' && (
            <button
              disabled={busy}
              className="outline"
              onClick={() => {
                switchTo('paste')
              }}
            >
              粘贴凭据
            </button>
          )}
          <button
            className="primary"
            onClick={action}
            disabled={
              (demo && route !== 'migrate') || busy || !paths.length || (route === 'paste' && !raw.trim())
            }
          >
            {busy ? spin : route === 'scan' ? <QrCode size={15} /> : null}
            {route === 'migrate' ? '迁移并连接' : route === 'scan' ? '获取二维码' : '识别并连接'}
          </button>
        </div>
      </>
    )
  return content
}
