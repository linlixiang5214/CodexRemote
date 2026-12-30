import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { Notice } from './coordination.js'
import { options, policy, type Engine, type Frame } from './rpc.js'
import type { IM, Route } from './types.js'

export function recommended(im: IM, previous: boolean): Route {
  if (previous) return 'migrate'
  return im === 'feishu' ? 'scan' : 'paste'
}

// This ephemeral turn only sees a fixed vocabulary. No project, user input, bot ID,
// secret, QR URL or login file is interpolated into its input or read from its output.
export async function plan(rpc: Engine, root: string, im: IM, previous: boolean) {
  const cwd = join(root, 'setup')
  mkdirSync(cwd, { recursive: true, mode: 0o700 })
  const scope = options(cwd)
  const fallback = recommended(im, previous)
  let timer: ReturnType<typeof setTimeout> | undefined
  let answer = ''
  let threadId = ''
  let finish: (ok: boolean) => void
  const completed = new Promise<boolean>((resolve) => {
    finish = resolve
  })
  const item = (e: Frame) => {
    if (e.threadId === threadId && e.item?.type === 'agentMessage') answer = e.item.text
  }
  const end = (e: Frame) => {
    if (e.threadId === threadId) finish(e.turn?.status === 'completed')
  }
  const work = async () => {
    const res = await rpc.call('thread/start', {
      ...scope,
      ephemeral: true,
      developerInstructions:
        '你是 Codex Remote 的本机配置助手。禁止调用任何工具、读取文件或访问网络。输出符合 JSON Schema 的一项接入方案，并为当前平台生成一句具体的下一步操作提示。',
      config: {
        ...scope.config,
        features: { shell_tool: false, multi_agent: false, apps: false, hooks: false, plugins: false }
      }
    })
    threadId = res.thread.id
    rpc.on('item/completed', item)
    rpc.on('turn/completed', end)
    const text =
      '为个人机器人选择最省步骤的接入方式。已有旧配置优先 migrate，否则飞书 scan，企业微信 paste。用户需要在手机授权或在本机提供凭据。平台：' +
      (im === 'feishu' ? '飞书' : '企业微信') +
      '。旧配置：' +
      (previous ? '有' : '无') +
      '。给出 35 个汉字内的中文提示。迁移时要提醒核对目录和关闭旧客户端，扫码仅可创建个人机器人，企微需要智能机器人 API 模式长连接。禁止要求发送密钥，禁止提供网址或命令。'
    await rpc.call('turn/start', {
      threadId,
      input: [{ type: 'text', text }],
      cwd,
      approvalPolicy: 'never',
      sandboxPolicy: policy(false),
      effort: 'low',
      outputSchema: {
        type: 'object',
        properties: {
          route: { type: 'string', enum: ['migrate', 'scan', 'paste'] },
          tip: { type: 'string' }
        },
        required: ['route', 'tip'],
        additionalProperties: false
      }
    })
    if (!(await completed)) throw Error()
    const { route, tip } = JSON.parse(answer)
    if (route !== fallback) throw Error()
    const safe =
      typeof tip === 'string' &&
      /^[\p{Script=Han}，。、！「」“” （）A-Za-z]{4,65}$/u.test(tip) &&
      !/(上传|分享|发送|转发|粘贴密钥)/.test(tip)
    return { route: route as Route, assisted: true, ...(safe ? { tip } : {}) }
  }
  try {
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error()), 22000)
    })
    return await Promise.race([work(), deadline])
  } catch {
    return { route: fallback, assisted: false }
  } finally {
    clearTimeout(timer)
    finish!(false)
    rpc.off?.('item/completed', item)
    rpc.off?.('turn/completed', end)
    rpc.close()
  }
}

export class FeishuRegistration {
  private code = ''
  private expires = 0
  private next = 0
  private interval = 0
  private controller = new AbortController()
  private polling = false
  constructor(
    private request = fetch,
    private now = Date.now
  ) {}
  cancel() {
    this.controller.abort()
    this.code = ''
  }
  private async post(data: Record<string, string>) {
    try {
      const res = await this.request('https://accounts.feishu.cn/oauth/v1/app/registration', {
        method: 'POST',
        body: new URLSearchParams(data),
        redirect: 'error',
        signal: AbortSignal.any([AbortSignal.timeout(12000), this.controller.signal])
      })
      if (res.status >= 500 || res.status === 429) throw Error()
      const json = (await res.json()) as Frame
      if (this.controller.signal.aborted || !json || typeof json !== 'object') throw Error()
      return json
    } catch {
      throw new Notice('飞书暂时不可用，请重试或使用已有凭据。')
    }
  }
  async begin() {
    const init = await this.post({ action: 'init', archetype: 'PersonalAgent' })
    if (init.error || !init.supported_auth_methods?.includes('client_secret'))
      throw new Notice('当前飞书环境不支持扫码创建，请使用已有凭据。')
    const r = await this.post({
      action: 'begin',
      archetype: 'PersonalAgent',
      auth_method: 'client_secret',
      request_user_info: 'open_id tenant_brand'
    })
    let url: URL
    try {
      url = new URL(
        r.verification_uri_complete ||
          'https://open.feishu.cn/page/cli?user_code=' + encodeURIComponent(r.user_code || '')
      )
      if (
        !['https://open.feishu.cn', 'https://accounts.feishu.cn'].includes(url.origin) ||
        url.username ||
        url.password ||
        (!r.verification_uri_complete && !r.user_code) ||
        !r.device_code ||
        typeof r.device_code !== 'string' ||
        r.error
      )
        throw Error()
    } catch {
      throw new Notice('飞书未返回有效的授权地址，请使用已有凭据。')
    }
    this.code = r.device_code
    this.interval = Math.max(3, Math.min(30, Number(r.interval) || 5)) * 1000
    this.expires = this.now() + Math.min(900, Number(r.expire_in || r.expires_in) || 300) * 1000
    this.next = this.now() + this.interval
    return {
      image: await (await import('qrcode')).default.toDataURL(url.href, { width: 304, margin: 3 }),
      expires: this.expires,
      wait: this.interval
    }
  }
  async poll() {
    if (!this.code || this.now() >= this.expires) throw new Notice('二维码已过期，请重新获取。')
    if (this.polling || this.now() < this.next) return { wait: Math.max(1000, this.next - this.now()) }
    this.polling = true
    try {
      const r = await this.post({ action: 'poll', device_code: this.code })
      if (this.controller.signal.aborted || this.now() >= this.expires)
        throw new Notice('授权已过期，请重试。')
      if (r.user_info?.tenant_brand?.toLowerCase() === 'lark') throw new Notice('请使用国内飞书账号扫码。')
      if (typeof r.client_id === 'string' && typeof r.client_secret === 'string' && !r.error) {
        this.code = ''
        return { app: r.client_id as string, secret: r.client_secret as string }
      }
      if (r.error === 'access_denied') throw new Notice('已取消飞书授权。')
      if (r.error === 'expired_token') throw new Notice('二维码已过期，请重新获取。')
      if (r.error === 'slow_down') this.interval = Math.min(60000, this.interval + 5000)
      else if (r.error && r.error !== 'authorization_pending')
        throw new Notice('飞书授权未完成，请核对组织权限。')
      this.next = this.now() + this.interval
      return { wait: this.interval }
    } finally {
      this.polling = false
    }
  }
}

// Parse only app IDs and the accompanying Secret, never arbitrary commands or links.
export function parseBot(im: IM, raw: string) {
  if (!raw || raw.length > 4096 || /https?:\/\//i.test(raw))
    throw new Notice('请粘贴机器人 ID 和 Secret，不支持群 Webhook。')
  const text = raw.replace(/[{}"'，,；;：:=\s]+/g, ' ').trim()
  const idPattern = im === 'feishu' ? /^cli_[a-zA-Z0-9]{5,80}$/ : /^aib[\w-]{8,150}$/
  const values = text
    .split(' ')
    .filter(
      (t) =>
        !/^(?:app|bot|id|app[_-]?id|bot[_-]?id|secret|app[_-]?secret|bot[_-]?secret|密钥|机器人|机器人ID|应用ID|应用凭证)$/i.test(
          t
        )
    )
  const app = values.find((x) => idPattern.test(x))
  const secret = values.find((x) => x !== app && !idPattern.test(x) && /^[!-~]{12,512}$/.test(x))
  if (values.length !== 2 || !app || !secret) throw new Notice('未识别到一组 ID 和 Secret，请分别填写。')
  return { app, secret }
}
