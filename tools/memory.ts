// macOS, fresh local profile. Report each Electron process's physical footprint.
import { _electron as electron } from 'playwright-core'
import { mkdtempSync, realpathSync, mkdirSync, rmSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
const root = realpathSync(mkdtempSync(join(tmpdir(), 'remote-memory-')))
const home = join(root, 'codex')
mkdirSync(home)
const history = process.env.LONG_CHAT === '1'
if (history) {
  const { Store } = await import('../dist/store.js')
  const workspace = join(root, 'profile', 'workspace')
  mkdirSync(workspace, { recursive: true })
  const db = new Store(join(workspace, 'local.sqlite'))
  const project = join(root, 'demo')
  mkdirSync(project)
  db.put('settings', JSON.stringify({ projects: [project], bots: {} }))
  const task = db.add(project, 'sample')
  db.update(task, '已完成')
  for (let i = 0; i < 30; i++) {
    db.entry(task.id, 'user', 'desktop', '第 ' + (i + 1) + ' 轮检查')
    db.entry(
      task.id,
      'answer',
      'codex',
      '### 结果 ' +
        (i + 1) +
        '\n\n' +
        '- 检查任务列表，记录断网和恢复后的变化。\n- **验证完成**，更新项目测试记录。\n'.repeat(18)
    )
  }
  db.close()
}
const ready = history ? '结果 30' : '从一个项目开始'
const exe = process.argv[2]
const app = await electron.launch({
  executablePath: resolve(exe || 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
  args: ['--user-data-dir=' + join(root, 'profile'), ...(exe ? [] : [process.env.APP_DIR || '.'])],
  env: { ...process.env, CODEX_HOME: home } as Record<string, string>
})
async function sample(label: string) {
  await delay(4500)
  const metrics = await app.evaluate(({ app }) => app.getAppMetrics().map((p) => [p.type, p.pid]))
  const values = JSON.parse(
    execFileSync(
      'python3',
      [
        '-c',
        `
import ctypes as ct, sys, json
lib=ct.CDLL('/usr/lib/libproc.dylib')
def footprint(pid):
    buf=(ct.c_uint64*64)()
    if lib.proc_pid_rusage(int(pid),0,ct.byref(buf)): raise RuntimeError('proc_pid_rusage')
    return round(buf[9]/1048576,1)
print(json.dumps([footprint(p) for p in sys.argv[1:]]))
`,
        ...metrics.map((p) => String(p[1]))
      ],
      { encoding: 'utf8' }
    )
  )
  console.log(
    label,
    metrics.map((p, i) => p[0] + ' ' + values[i]),
    'MiB',
    values.reduce((a: number, b: number) => a + b, 0).toFixed(1)
  )
}
try {
  const page = await app.firstWindow()
  await page.getByText(ready, { exact: true }).waitFor({ timeout: 12000 })
  await sample('visible')
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  await sample('closed')
  await app.evaluate(({ app }) => {
    app.emit('activate')
  })
  const restored = await app.firstWindow({ timeout: 8000 })
  await restored.getByText(ready, { exact: true }).waitFor({ timeout: 8000 })
  await sample('reopened')
  if (history && (await restored.getByText('加载更早的消息').count())) {
    for (const n of [12, 24, 36, 48]) {
      if ((await restored.locator('.entry').count()) !== n) throw Error('unexpected history size')
      await restored.getByText('加载更早的消息').click()
      await restored
        .locator('.entry')
        .nth(n + 11)
        .waitFor({ timeout: 4000 })
    }
    console.log('PASS paged chat, all 60 entries available')
  }
} finally {
  await app.close()
  rmSync(root, { recursive: true, force: true })
}
