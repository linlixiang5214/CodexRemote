import { basename } from 'node:path'
import type { Frame } from './rpc.js'

export function scrub(s: string) {
  return s
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-]*PRIVATE KEY-----|$)/gi, '[已隐藏私钥]')
    .replace(
      /(?:sk-[\w-]{12,}|(?:bearer\s+|(?:api[_-]?key|token|password|(?:app|bot)?[_-]?secret|authorization)["']?\s*[:=]\s*["']?)[^\s,"']+)/gi,
      '[已隐藏凭据]'
    )
    .replace(/\/bind\s+\S+/gi, '[已隐藏配对码]')
    .replace(/<at\b/gi, '＜at')
}
export function short(s: string, size = 90) {
  const value = scrub(s)
    .replace(/[\s\u0000-\u001f]+/g, ' ')
    .trim()
  return value.length > size ? value.slice(0, size - 1) + '…' : value
}
export function duration(ms: number) {
  const secs = Math.floor(ms / 1000)
  return (secs >= 60 ? Math.floor(secs / 60) + ' 分 ' : '') + (secs % 60) + ' 秒'
}
function operation(item: Frame) {
  if (item.type === 'fileChange')
    return (
      '修改 ' +
      (item.changes
        ?.map((v: Frame) => basename(v.path || ''))
        .slice(0, 3)
        .join('、') || '项目文件')
    )
  if (item.type === 'contextCompaction') return '压缩会话上下文'
  if (item.type === 'webSearch') return '检索资料'
  if (item.type === 'imageView') return '检查图片'
  if (item.type === 'mcpToolCall' || item.type === 'dynamicToolCall') return '调用工具'
  if (item.type !== 'commandExecution') return ''
  const action = item.commandActions?.[0]
  if (action?.type === 'read') return '读取 ' + basename(action.path || action.name || '项目文件')
  if (action?.type === 'listFiles') return '查看目录结构'
  if (action?.type === 'search') return '搜索项目内容'
  const cmd = String(item.command || '')
  if (/\b(xcodebuild|swift build|tsc|make|npm run build)\b/.test(cmd)) return '编译项目'
  if (/\b(test|pytest|jest|vitest)\b/.test(cmd)) return '运行测试'
  if (/\bgit (status|log|diff|show)\b/.test(cmd)) return '检查 Git 变更'
  if (/\b(ls|find|tree|pwd)\b/.test(cmd)) return '检查工作目录'
  if (/\b(cat|head|tail|sed)\b/.test(cmd)) return '读取文件'
  return '执行本地命令'
}
export class Progress {
  start = Date.now()
  activity = '正在分析任务'
  summary = ''
  private message = ''
  private draft = ''
  plan: string[] = []
  tools = 0
  recent: string[] = []
  get elapsed() {
    return duration(Date.now() - this.start)
  }
  get history() {
    return this.recent.join('  →  ')
  }
  event(method: string, p: Frame) {
    if (method === 'turn/plan/updated' && Array.isArray(p.plan)) {
      const done = p.plan.filter((q: Frame) => q.status === 'completed').length
      const current = p.plan.find((q: Frame) => q.status === 'inProgress')
      this.plan = [
        '计划进度 ' + done + '/' + p.plan.length,
        ...p.plan
          .slice(-6)
          .map(
            (q: Frame) =>
              (q.status === 'completed' ? '✓ ' : q.status === 'inProgress' ? '› ' : '○ ') +
              short(String(q.step), 70)
          )
      ]
      if (current) this.activity = short(current.step)
      return true
    }
    if (method === 'item/agentMessage/delta') {
      if (p.itemId !== this.message || !this.message || typeof p.delta !== 'string') return false
      if (this.draft.length >= 1600) return false
      this.draft += p.delta.slice(0, 1600 - this.draft.length)
      // Present only public message text up to complete punctuation boundaries.
      const end = Math.max(...['。', '！', '？', '\n', '. '].map((c) => this.draft.lastIndexOf(c)))
      if (end < 0) return false
      const next = short(this.draft.slice(0, end + 1), 420)
      if (next === this.summary) return false
      this.summary = next
      return true
    }
    const item = p.item
    if (!item) return false
    const end = method === 'item/completed'
    if (item.type === 'agentMessage') {
      this.message = end ? '' : item.id || ''
      this.draft = ''
      if (end && ['commentary', 'partial_answer'].includes(item.phase) && item.text) {
        this.summary = short(item.text, 420)
        this.activity = '继续处理任务'
      } else if (!end && item.phase === 'final_answer') this.activity = '正在整理结果'
      else return false
      return true
    }
    const label = short(operation(item))
    if (!label) return false
    if (!end) this.activity = '正在' + label
    else {
      this.tools++
      const failed = item.status === 'failed' || (typeof item.exitCode === 'number' && item.exitCode !== 0)
      this.recent.push((failed ? '检查结果 · ' : '') + label)
      this.recent = this.recent.slice(-3)
      this.activity = failed ? '正在检查执行结果' : '已' + label + '，继续分析'
    }
    return true
  }
  lines(finished: boolean) {
    return [
      ...(finished ? [] : [this.activity, this.summary, ...this.plan]),
      this.history ? '最近操作 · ' + this.history : ''
    ].filter(Boolean)
  }
}
