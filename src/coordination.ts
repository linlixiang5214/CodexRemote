import { overlap } from './store.js'

// Reserve before any asynchronous work. All platform adapters use the same pool.
export class Reservations {
  private jobs = new Map<string, { path: string; exclusive: boolean }>()
  conflict(path: string, exclusive: boolean) {
    if (this.jobs.size >= 3) return '已有 3 个任务在运行，请稍后再试。'
    for (const job of this.jobs.values()) {
      if ((exclusive || job.exclusive) && overlap(job.path, path))
        return '此项目还有任务在运行。写入须独占目录，请稍后重试。'
    }
    return ''
  }
  take(id: string, path: string, exclusive: boolean) {
    if (this.jobs.has(id)) return '这个会话已有任务。'
    const conflict = this.conflict(path, exclusive)
    if (conflict) return conflict
    this.jobs.set(id, { path, exclusive })
    return ''
  }
  release(id: string) {
    this.jobs.delete(id)
  }
  get size() {
    return this.jobs.size
  }
}
export class Notice extends Error {}
