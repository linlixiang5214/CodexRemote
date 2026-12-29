import {
  constants,
  closeSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { basename, join } from 'node:path'
import { homedir } from 'node:os'
import { Notice } from './coordination.js'
import { RPC, type Engine } from './rpc.js'

const invalid = '登录文件无效，请选择自己的 Codex auth.json。'
const maxSize = 512 * 1024
export function readLogin(path: string) {
  let fd: number | undefined
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > maxSize || !stat.size) throw Error()
    const data = JSON.parse(readFileSync(fd, 'utf8'))
    const token = (s: unknown) => typeof s === 'string' && /^[!-~]{12,32768}$/.test(s)
    if (token(data.OPENAI_API_KEY) && !data.tokens) return { OPENAI_API_KEY: data.OPENAI_API_KEY as string }
    const t = data.tokens
    if (
      !token(t.access_token) ||
      !token(t.id_token) ||
      !token(t.refresh_token) ||
      data.OPENAI_API_KEY ||
      (data.auth_mode && data.auth_mode !== 'chatgpt')
    )
      throw Error()
    return {
      auth_mode: 'chatgpt',
      tokens: {
        access_token: t.access_token,
        id_token: t.id_token,
        refresh_token: t.refresh_token,
        account_id: typeof t.account_id === 'string' ? t.account_id : undefined
      },
      last_refresh: typeof data.last_refresh === 'string' ? data.last_refresh : undefined
    }
  } catch {
    throw new Notice(invalid)
  } finally {
    if (fd !== undefined) closeSync(fd)
  }
}
export async function validateKey(key: string, request = fetch) {
  if (!/^sk-[!-~]{15,500}$/.test(key)) throw new Notice('请填写有效的 OpenAI API Key。')
  let status: number
  try {
    const result = await request('https://api.openai.com/v1/models', {
      headers: { Authorization: 'Bearer ' + key },
      redirect: 'error',
      signal: AbortSignal.timeout(12000)
    })
    status = result.status
    await result.body?.cancel()
  } catch {
    throw new Notice('无法访问 OpenAI，请检查网络后重试。')
  }
  if (status === 401) throw new Notice('API Key 无效或已过期。')
  if (status === 403) throw new Notice('此 Key 无权读取模型列表，请检查项目权限。')
  if (status !== 200) throw new Notice('OpenAI 暂时无法验证这个 Key，请稍后重试。')
}
export async function verifyAccount(rpc: Engine, privatePath?: string) {
  const { account } = await rpc.call('account/read', { refreshToken: false })
  if (account?.type === 'chatgpt') {
    const limits = await rpc.call('account/rateLimits/read', {})
    if (!limits.rateLimits) throw new Notice('无法验证 ChatGPT 登录。')
    return 'ChatGPT'
  }
  if (account?.type === 'apiKey') {
    if (privatePath) {
      const key = readLogin(join(privatePath, 'auth.json')).OPENAI_API_KEY
      if (!key) throw new Notice(invalid)
      await validateKey(key)
    } else {
      // Let Codex handle its own credential store, including the system keychain.
      const models = await rpc.call('model/list', { limit: 1 })
      if (!models.data?.length) throw new Notice('未找到可用模型。')
    }
    return 'API Key'
  }
  throw new Notice('请先登录 Codex。')
}

type Input = { kind: 'local' | 'browser' } | { kind: 'key'; key: string } | { kind: 'file'; path: string }
export class Login {
  readonly system = process.env.CODEX_HOME || join(homedir(), '.codex')
  private directory: string
  private pointer: string
  private active = ''
  private pending?: Engine
  private cancelBrowser?: () => void
  private closed = false
  private cancelled = false
  constructor(
    private root: string,
    private connect: (dir: string) => Engine
  ) {
    this.directory = join(root, 'profiles')
    this.pointer = join(root, 'active-profile')
    mkdirSync(this.directory, { recursive: true, mode: 0o700 })
    try {
      const id = readFileSync(this.pointer, 'utf8')
      if (/^login-[A-Za-z0-9]{6}$/.test(id)) this.active = join(this.directory, id)
    } catch {}
  }
  get path() {
    return this.active || this.system
  }
  get custom() {
    return !!this.active
  }
  async verify() {
    const rpc = this.connect(this.path)
    try {
      return await verifyAccount(rpc, this.active)
    } finally {
      rpc.close()
    }
  }
  cancel() {
    this.cancelled = true
    this.cancelBrowser?.()
    this.pending?.close()
  }
  close() {
    this.closed = true
    this.cancel()
    this.pending?.close()
  }
  async change(input: Input, open: (url: string) => Promise<void>, beforeCommit: () => void) {
    if (this.pending) throw new Notice('正在登录，请稍候。')
    this.cancelled = false
    if (input.kind === 'file') {
      try {
        if (realpathSync(input.path) === realpathSync(join(this.system, 'auth.json'))) input = { kind: 'local' }
      } catch {}
    }
    const dir = input.kind === 'local' ? '' : mkdtempSync(join(this.directory, 'login-'))
    let committed = false
    try {
      if (dir)
        writeFileSync(join(dir, 'config.toml'), 'cli_auth_credentials_store = "file"\n', {
          mode: 0o600,
          flag: 'wx'
        })
      if (input.kind === 'file') {
        const data = readLogin(input.path)
        writeFileSync(join(dir, 'auth.json'), JSON.stringify(data), { mode: 0o600, flag: 'wx' })
      }
      const rpc = (this.pending = this.connect(dir || this.system))
      if (input.kind === 'key') {
        const apiKey = input.key.trim()
        if (!/^sk-[!-~]{15,500}$/.test(apiKey)) throw new Notice('请填写有效的 OpenAI API Key。')
        // The private app-server socket is owned by this user. Never pass a key on the command line.
        await rpc.call('account/login/start', { type: 'apiKey', apiKey })
      } else if (input.kind === 'browser') {
        const res = await rpc.call('account/login/start', { type: 'chatgpt' })
        if (this.cancelled) throw new Notice('已取消登录。')
        const url = new URL(res.authUrl)
        if (url.origin !== 'https://auth.openai.com' || url.username || url.password || !res.loginId)
          throw new Notice('登录地址无效。')
        await new Promise<void>((resolve, reject) => {
          const finish = (ok: boolean) => {
            this.cancelBrowser = undefined
            clearTimeout(timer)
            rpc.off?.('account/login/completed', done)
            ok ? resolve() : reject(new Notice('登录已取消、超时或未获授权。'))
          }
          const done = (e: any) => {
            if (e.loginId === res.loginId) finish(e.success === true)
          }
          const timer = setTimeout(() => finish(false), 180000)
          this.cancelBrowser = () => finish(false)
          rpc.on('account/login/completed', done)
          void open(url.href).catch(() => finish(false))
        })
      } else if (input.kind !== 'file' && input.kind !== 'local') throw new Notice('登录方式无效。')
      const mode = await verifyAccount(rpc, dir)
      if (this.closed || this.cancelled) throw new Notice('已取消登录。')
      beforeCommit()
      const prev = this.active
      const tmp = join(this.directory, 'active.tmp')
      rmSync(tmp, { force: true })
      writeFileSync(tmp, dir ? basename(dir) : '', { mode: 0o600, flag: 'wx' })
      renameSync(tmp, this.pointer)
      this.active = dir
      committed = true
      if (prev && prev !== dir) {
        // Only remove an obsolete app-owned credential. Keep rollouts and the system profile intact.
        try {
          rmSync(join(prev, 'auth.json'), { force: true })
        } catch {}
      }
      return mode
    } finally {
      this.cancelBrowser = undefined
      this.pending?.close()
      this.pending = undefined
      if (dir && !committed) rmSync(dir, { recursive: true, force: true })
    }
  }
}
