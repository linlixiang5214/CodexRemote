import type { Engine, Frame } from './rpc.js'
import type { Store } from './store.js'

export interface Choice {
  model: string
  effort: string
}
export interface Selector {
  label: string
  cmd: string
  selected: string
  choices: { id: string; label: string }[]
}
type Model = { id: string; label: string; efforts: string[]; defaultEffort: string }
const ids = /^[\w.-]{1,72}$/
const names: Record<string, string> = {
  none: '无',
  minimal: '极低',
  low: '低',
  medium: '中',
  high: '高',
  xhigh: '超高',
  max: '最大',
  ultra: '极高',
  persistent: '持续'
}
export function effortLabel(s: string) {
  return names[s] ? names[s] + ' · ' + s : s
}
export class Models {
  private all: Model[] = []
  private base?: Choice
  private pending?: Promise<void>
  constructor(
    private engine: Engine,
    private db: Store
  ) {}
  async init(dir: string) {
    if (this.all.length) return
    if (!this.pending)
      this.pending = this.read(dir)
        .catch(() => {})
        .finally(() => {
          this.pending = undefined
        })
    await this.pending
  }
  private async read(dir: string) {
    const { data } = await this.engine.call('model/list', { includeHidden: false, limit: 100 })
    const rows = (data || []).filter(
      (m: Frame) => !m.hidden && typeof m.model === 'string' && ids.test(m.model)
    )
    if (!rows.length) return
    const { config } = await this.engine
      .call('config/read', { cwd: dir, includeLayers: false })
      .catch(() => ({ config: {} }))
    this.all = rows.map((m: Frame) => ({
      id: m.model,
      label: String(m.displayName || m.model).slice(0, 48),
      defaultEffort: m.defaultReasoningEffort || '',
      efforts: (m.supportedReasoningEfforts || [])
        .map((e: Frame) => e.reasoningEffort)
        .filter((v: string) => ids.test(v))
    }))
    const model =
      this.all.find((m) => m.id === config?.model) ||
      this.all.find((m) => m.id === rows.find((x: Frame) => x.isDefault)?.model) ||
      this.all[0]
    this.base = { model: model.id, effort: this.pick(model, config?.model_reasoning_effort) }
  }
  private pick(m: Model, s?: string) {
    return s && m.efforts.includes(s)
      ? s
      : m.efforts.includes(m.defaultEffort)
        ? m.defaultEffort
        : m.efforts[0] || ''
  }
  get(id: number): Choice {
    const saved = this.db.get('choice:' + id)
    const c: Choice = saved ? JSON.parse(saved) : this.base
    const m = this.all.find((m) => m.id === c?.model)
    return m ? { model: m.id, effort: this.pick(m, c.effort) } : this.base || { model: '', effort: '' }
  }
  set(id: number, model: string, effort?: string) {
    const m = this.all.find((m) => m.id === model)
    if (!m || (effort && !m.efforts.includes(effort))) return false
    this.db.put('choice:' + id, JSON.stringify({ model, effort: this.pick(m, effort || this.get(id).effort) }))
    return true
  }
  copy(from: number, to: number) {
    const c = this.get(from)
    if (c.model) this.set(to, c.model, c.effort)
  }
  menu(id: number): Selector[] {
    const c = this.get(id),
      m = this.all.find((m) => m.id === c.model)
    if (!m) return []
    const menu: Selector[] = [
      {
        label: '模型',
        cmd: '/model ' + id,
        selected: m.id,
        choices: this.all.map(({ id, label }) => ({ id, label }))
      }
    ]
    if (m.efforts.length)
      menu.push({
        label: '推理强度',
        cmd: '/effort ' + id,
        selected: c.effort,
        choices: m.efforts.map((v) => ({ id: v, label: '推理 ' + effortLabel(v) }))
      })
    return menu
  }
}
