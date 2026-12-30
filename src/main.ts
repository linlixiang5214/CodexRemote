import {
  app,
  BrowserWindow,
  Menu,
  powerMonitor,
  Tray,
  clipboard,
  dialog,
  ipcMain,
  nativeImage,
  safeStorage,
  session,
  shell
} from 'electron'
import { readFileSync, existsSync, writeFileSync, accessSync, constants, realpathSync } from 'node:fs'
import { dirname, join, delimiter } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawn } from 'node:child_process'
import { Login } from './auth.js'
import { plan, FeishuRegistration, parseBot } from './setup.js'
import { homedir } from 'node:os'
import { available, legacy, migrate, legacyRunning } from './legacy.js'
import { Hub } from './hub.js'
import { RPC } from './rpc.js'
import { Notice } from './coordination.js'
import { names, platforms, type Action, type IM } from './types.js'
import { checkProject, type Task } from './store.js'
process.umask(0o077)
// Text-only workspace. Keep Chromium from retaining Metal surfaces between window opens.
app.disableHardwareAcceleration()
const here = dirname(fileURLToPath(import.meta.url))
const home = homedir()
process.env.PATH = [
  join(home, '.local/bin'),
  '/opt/homebrew/bin',
  '/usr/local/bin',
  '/usr/bin',
  '/bin',
  process.env.PATH || ''
].join(delimiter)
function locate() {
  for (const d of process.env.PATH!.split(delimiter)) {
    if (!d.startsWith('/')) continue
    const path = join(d, 'codex')
    try {
      accessSync(path, constants.X_OK)
      return path
    } catch {}
  }
  for (const dir of ['/Applications', join(home, 'Applications')]) {
    const path = join(dir, 'Codex.app/Contents/Resources/codex')
    try {
      accessSync(path, constants.X_OK)
      return path
    } catch {}
  }
  return ''
}
const legacyRoot = join(home, 'Library', 'Application Support')
let login: Login
let auth = { source: '', custom: false, detail: '' }
let checking: Promise<void> | undefined
let changing = false
let checkedAt = 0
let scan: { flow: FeishuRegistration; paths: string[] } | undefined
let planner: RPC | undefined
function cancelSetup() {
  scan?.flow.cancel()
  scan = undefined
  planner?.close()
  planner = undefined
}

const page = pathToFileURL(join(here, 'index.html')).href
let win: BrowserWindow,
  tray: Tray,
  hub: Hub,
  engine: RPC,
  leaving = false
let refresh: NodeJS.Timeout | undefined
function changed() {
  if (refresh || leaving) return
  refresh = setTimeout(() => {
    refresh = undefined
    if (win && !win.isDestroyed() && win.isVisible()) win.webContents.send('changed')
    if (tray) tray.setToolTip('Codex Remote · ' + (hub?.pool.size || 0) + ' 项运行中')
  }, 100)
}
function signedIn(mode: string) {
  checkedAt = Date.now()
  auth = { source: mode, custom: login.custom, detail: '' }
  hub.setLogin('已登录')
}
async function check() {
  if (checking) return checking
  if (changing) throw new Notice('正在切换登录。')
  const verify = async () => {
    if (hub.login !== '已登录') hub.setLogin('检测中')
    auth = { source: '', custom: login.custom, detail: '' }
    if (!locate()) {
      hub.setLogin('未找到 Codex')
      auth.detail = '安装 Codex CLI 或 Codex 桌面端后重新检测。'
      return
    }
    try {
      const mode = await login.verify()
      if (!hub.busy && hub.login !== '已登录') engine.useProfile(login.path, locate())
      signedIn(mode)
    } catch (e) {
      checkedAt = 0
      auth.detail = e instanceof Notice ? e.message : '请检查网络或重新登录。'
      hub.setLogin(e instanceof Notice ? '需要登录' : '验证失败')
    }
  }
  checking = verify().finally(() => {
    checking = undefined
    changed()
  })
  return checking
}
async function requireLogin(force = false) {
  if (changing) throw new Notice('正在切换登录。')
  if (checking) await checking
  else if (force || hub.login !== '已登录' || Date.now() - checkedAt > 60000) await check()
  if (hub.login !== '已登录') throw new Notice(auth.detail || '请先登录 Codex。')
}
async function changeLogin(a: Extract<Action, { op: 'login' }>) {
  if (checking) await checking
  if (!locate()) throw new Notice('请先安装 Codex。')
  if (changing || hub.busy || planner || scan) throw new Notice('请等任务或连接操作结束后再切换。')
  changing = true
  try {
    let file = ''
    if (a.kind === 'file') {
      const result = await dialog.showOpenDialog(win, {
        properties: ['openFile', 'showHiddenFiles'],
        filters: [{ name: 'Codex 登录文件', extensions: ['json'] }],
        title: '选择自己的 Codex auth.json'
      })
      if (result.canceled || !result.filePaths[0]) return { cancelled: true }
      file = result.filePaths[0]
    }
    const mode = await login.change(
      a.kind === 'file'
        ? { kind: 'file', path: file }
        : a.kind === 'key'
          ? { kind: 'key', key: a.key }
          : { kind: a.kind },
      (url) => shell.openExternal(url),
      () => {
        if (hub.busy) throw new Notice('任务进行中，登录未切换。')
      }
    )
    engine.useProfile(login.path, locate())
    signedIn(mode)
    show()
    return { note: 'Codex 已连接 · ' + mode }
  } catch (e) {
    if (e instanceof Notice) throw e
    throw new Notice('未能验证此登录，已保留原来的账号。请检查网络或凭据。')
  } finally {
    changing = false
    changed()
  }
}
function previous(im: IM) {
  const old = legacy(legacyRoot, im)
  const valid = new Set<string>()
  for (const p of old.paths)
    try {
      valid.add(checkProject(p, join(app.getPath('userData'), 'workspace')))
    } catch {}
  return { app: old.app, paths: [...valid] }
}
async function importBot(im: IM, paths: string[], full?: boolean) {
  if (!paths.length || paths.length > 3 || hub.settings.bots[im]) throw new Notice('请检查项目和机器人连接。')
  const old = previous(im)
  if (paths.some((p) => !hub.settings.projects.includes(p) && !old.paths.includes(p)))
    throw new Notice('请选择已添加的项目。')
  if (legacyRunning(im)) throw new Notice('请先退出旧版' + names[im] + '客户端。')
  const credentials = await migrate(legacyRoot, im)
  if (credentials.app !== old.app) throw new Notice('旧配置已变更，请重新选择。')
  for (const p of paths) hub.addFolder(p)
  return finishSetup(im, paths, credentials, full)
}
async function importBoth() {
  const list = platforms.map((im) => ({ im, ...previous(im) }))
  if (list.some((item) => !item.paths.length || hub.settings.bots[item.im]))
    throw new Notice('部分旧项目不可用，请分别连接。')
  if (list.some((item) => legacyRunning(item.im))) throw new Notice('请先退出正在运行的旧客户端。')
  const detail =
    list.map((v) => names[v.im] + ' · 个人私聊完全控制\n' + v.paths.join('\n')).join('\n\n') +
    '\n\n沿用原私聊配对并从钥匙串读取密钥。两端均可联网、读写项目外文件。群需求保持只读。如需限制权限，请分别迁移。'
  if (!(await confirm('将这两个机器人迁移到工作台？', detail, '一起迁移'))) return {}
  const notes: string[] = []
  for (const item of list) {
    try {
      const result = await importBot(item.im, item.paths)
      notes.push(names[item.im] + ' · ' + result.note)
    } catch (e) {
      notes.push(names[item.im] + ' · ' + (e instanceof Notice ? e.message : '迁移未完成，请单独重试。'))
    }
  }
  return { note: notes.join(' ') }
}
function verifyPaths(paths: string[]) {
  if (
    !Array.isArray(paths) ||
    !paths.length ||
    paths.length > 3 ||
    new Set(paths).size !== paths.length ||
    paths.some((p) => !hub.settings.projects.includes(p))
  )
    throw new Notice('请先选择一至三个具体项目。')
}
function finishSetup(im: IM, paths: string[], credentials: { app: string; secret: string }, full?: boolean) {
  verifyPaths(paths)
  hub.addBot(im, paths, credentials, full)
  const paired = hub.snapshot().channels.find((c) => c.im === im)?.paired
  return { note: paired ? '已迁移私聊配对，正在连接。' : '已保存。在线后点击「配对指令」，发给机器人私聊。' }
}
const quote = (s: string) => "'" + s.replace(/'/g, "'\\''") + "'"
// The .command process execs Codex, retaining its PID. Don't recycle a live terminal's server.
const terminals = new Map<string, number>()
let terminalSeq = 0
function attached(file: string) {
  const started = terminals.get(file)
  if (!started) return false
  if (Date.now() - started < 15000) return true
  try {
    const pid = Number(readFileSync(file + '.pid', 'utf8'))
    if (Number.isSafeInteger(pid) && pid > 1) {
      process.kill(pid, 0)
      return true
    }
  } catch {}
  terminals.delete(file)
  return false
}
function terminal(t: Task, automatic = false) {
  const socket = engine.endpoint,
    bin = locate()
  if (
    !bin ||
    !socket ||
    !/^\/private\/tmp\/codex-remote-[a-zA-Z0-9]+\/bridge\.sock$/.test(socket) ||
    !existsSync(socket) ||
    realpathSync(t.project) !== t.project ||
    !/^[\w-]{1,96}$/.test(t.thread)
  )
    throw new Notice('请检查终端和 Codex。')
  const prefix = join(dirname(socket), 'Codex-' + t.thread + '.')
  if (automatic && [...terminals.keys()].some((file) => file.startsWith(prefix) && attached(file))) return
  const file = prefix + ++terminalSeq + '.command'
  writeFileSync(
    file,
    [
      '#!/bin/zsh -f',
      'umask 077',
      'print -r -- $$ > ' + quote(file + '.pid'),
      'export PATH=' + quote(process.env.PATH!),
      'cd -- ' + quote(t.project) + ' || exit 1',
      'exec ' + quote(bin) + ' --remote ' + quote('unix://' + socket) + ' resume ' + quote(t.thread),
      ''
    ].join('\n'),
    { mode: 0o700 }
  )
  terminals.set(file, Date.now())
  const proc = spawn('/usr/bin/open', ['-a', 'Terminal', file], { stdio: 'ignore' })
  const failed = () => {
    terminals.delete(file)
    hub.error = '无法打开系统终端。'
    changed()
  }
  proc.once('error', failed)
  proc.once('exit', (code) => {
    if (code !== 0) failed()
  })
}
function protect(plain: string) {
  if (!safeStorage.isEncryptionAvailable()) throw new Notice('钥匙串不可用，未保存密钥。')
  return safeStorage.encryptString(plain).toString('base64')
}
async function copy(s: string) {
  await clipboard.writeText(s)
  setTimeout(async () => {
    try {
      if ((await clipboard.readText()) === s) await clipboard.clear()
    } catch {}
  }, 60000).unref()
}
function show() {
  if (leaving || !hub) return
  if (!win || win.isDestroyed()) return createWindow()
  win.show()
  changed()
  win.focus()
}
async function confirm(title: string, detail: string, button: string) {
  const r = await dialog.showMessageBox(win, {
    type: 'question',
    buttons: ['取消', button],
    defaultId: 0,
    cancelId: 0,
    message: title,
    detail
  })
  return r.response === 1
}
async function command(a: Action) {
  try {
    if ('im' in a && !platforms.includes(a.im)) throw new Notice('未知平台。')
    if (a.op === 'cancelLogin') {
      login.cancel()
      return {}
    }
    if (a.op === 'cancelScan') {
      cancelSetup()
      return {}
    }
    if (a.op === 'install') {
      await shell.openExternal('https://developers.openai.com/codex/cli/')
      return {}
    }
    if (a.op === 'login') return await changeLogin(a)
    if (
      [
        'plan',
        'import',
        'migrate',
        'migrateAll',
        'scan',
        'paste',
        'portal',
        'save',
        'reconnect',
        'pair',
        'handoff',
        'send',
        'previewReport',
        'terminal',
        'invite'
      ].includes(a.op)
    )
      await requireLogin(a.op === 'plan' || a.op === 'migrateAll')
    if (a.op === 'plan') {
      if (hub.settings.bots[a.im]) throw new Notice('该平台已有机器人。')
      cancelSetup()
      const root = join(app.getPath('userData'), 'workspace')
      const current = (planner = new RPC(locate(), root, login.path))
      const r = await plan(current, root, a.im, available(legacyRoot).includes(a.im))
      if (planner !== current) return { cancelled: true }
      planner = undefined
      return r
    }
    if (a.op === 'portal') {
      await shell.openExternal(
        a.im === 'feishu'
          ? 'https://open.feishu.cn/app'
          : 'https://work.weixin.qq.com/wework_admin/frame#apps'
      )
      return {}
    }
    if (a.op === 'migrateAll') return await importBoth()
    if (a.op === 'migrate') return await importBot(a.im, a.paths, a.full)
    if (a.op === 'paste') {
      verifyPaths(a.paths)
      if (hub.settings.bots[a.im]) throw new Notice('该平台已有机器人。')
      const credentials = parseBot(a.im, a.raw)
      return finishSetup(a.im, a.paths, credentials, a.full)
    }
    if (a.op === 'scan') {
      verifyPaths(a.paths)
      if (hub.settings.bots.feishu) throw new Notice('已连接飞书。')
      cancelSetup()
      const current = (scan = { flow: new FeishuRegistration(), paths: a.paths })
      try {
        const qr = await current.flow.begin()
        return current === scan ? { qr } : { cancelled: true }
      } catch (e) {
        if (scan === current) cancelSetup()
        throw e
      }
    }
    if (a.op === 'poll') {
      const current = scan
      if (!current) return { cancelled: true }
      try {
        const r = await current.flow.poll()
        if (current !== scan) return { cancelled: true }
        if (r.wait !== undefined) return { wait: r.wait }
        cancelSetup()
        await requireLogin()
        return finishSetup('feishu', current.paths, r, a.full)
      } catch (e) {
        if (scan === current) cancelSetup()
        throw e
      }
    }
    if (a.op === 'import') return { legacy: previous(a.im) }
    if (a.op === 'folder') {
      const result = await dialog.showOpenDialog(win, {
        properties: ['openDirectory', 'createDirectory'],
        title: '添加本地项目'
      })
      if (!result.canceled) return { key: hub.addFolder(result.filePaths[0]) }
      return {}
    }
    if (a.op === 'guide') {
      const problem = await shell.openPath(join(app.isPackaged ? process.resourcesPath : here, 'guide.html'))
      return problem ? { error: '无法打开使用说明。' } : {}
    }
    if (a.op === 'check') {
      await check()
      return {}
    }
    if (a.op === 'startup') {
      app.setLoginItemSettings({ openAtLogin: a.value })
      hub.startup = app.getLoginItemSettings().openAtLogin
      changed()
      return {}
    }
    if (
      a.op === 'save' &&
      a.full &&
      hub.settings.bots[a.im]?.full === false &&
      !(await confirm(
        '启用' + names[a.im] + '私聊完全控制？',
        '该私聊可联网、读写项目外的文件。仅限你本人控制的账号，团队群不会获得此权限。',
        '启用完全控制'
      ))
    )
      return { error: '已取消更改。' }
    if (
      a.op === 'forget' &&
      !(await confirm(
        '解除机器人配对？',
        '将清除本应用中的连接设置，并停用其群绑定。原本机历史会保留在独立数据文件中。',
        '解除配对'
      ))
    )
      return {}
    if (
      a.op === 'removeRoom' &&
      !(await confirm('解除群绑定？', '该群不能再提交、查询或接收进展，旧记录将从工作台隐藏。', '解除绑定'))
    )
      return {}
    if (
      a.op === 'send' &&
      a.target &&
      hub.snapshot().channels.find((c) => c.im === a.target)?.full &&
      !(await confirm(
        '在' + names[a.target] + '私聊中执行？',
        '完全控制允许读写项目外文件和联网，回复将发至' + names[a.target] + '私聊。',
        '同意并执行'
      ))
    )
      return { error: '已取消执行。' }
    if (
      a.op === 'send' &&
      a.write &&
      !(await confirm(
        '允许本轮修改项目？',
        'Codex 可修改或删除此目录内的文件，下一轮恢复只读。\n' + a.path,
        '允许本轮'
      ))
    )
      return { error: '已取消执行。' }
    return await hub.perform(a)
  } catch (e) {
    return { error: e instanceof Notice ? e.message : '未完成操作，请检查连接、项目目录和 Codex 登录。' }
  }
}
function createWindow() {
  win = new BrowserWindow({
    width: 1140,
    height: 750,
    minWidth: 910,
    minHeight: 610,
    show: false,
    backgroundColor: '#f5f7f7',
    title: 'Codex Remote',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 20, y: 20 },
    webPreferences: {
      preload: join(here, 'preload.cjs'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      devTools: !app.isPackaged
    }
  })
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  win.once('ready-to-show', show)
  // The renderer vetoes destruction for drafts and open dialogs.
  win.webContents.on('will-prevent-unload', (e) => {
    if (leaving) e.preventDefault()
    else win.hide()
  })
  void win.loadURL(page)
}
let idleSince = 0
let retryLoginAt = 0
function maintain() {
  if (leaving || changing) return
  if (hub.login === '验证失败' && Date.now() >= retryLoginAt && hub.reports.enabled) {
    retryLoginAt = Date.now() + 5 * 60000
    void check()
  }
  void hub.reports.tick().catch(() => {
    hub.error = '无法执行每日汇报，请检查本地数据。'
    changed()
  })
  if (!engine.endpoint || hub.busy || [...terminals.keys()].some(attached)) idleSince = 0
  else if (!idleSince) idleSince = Date.now()
  else if (Date.now() - Math.max(idleSince, engine.lastUsed) >= 180000) {
    idleSince = 0
    engine.releaseIdle()
  }
}
function start() {
  session.defaultSession.setPermissionRequestHandler((_w, _permission, cb) => cb(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  const root = join(app.getPath('userData'), 'workspace')
  login = new Login(app.getPath('userData'), (dir) => new RPC(locate(), root, dir))
  engine = new RPC(locate() || 'codex', root, login.path)
  hub = new Hub({
    requireLogin: true,
    root,
    engine,
    encrypt: protect,
    decrypt: (cipher) => safeStorage.decryptString(Buffer.from(cipher, 'base64')),
    openTerminal: terminal,
    copy,
    changed
  })
  engine.on('disconnected', () => {
    terminals.clear()
    idleSince = 0
  })
  hub.startup = app.getLoginItemSettings().openAtLogin
  const serve = (name: string, fn: (arg: any) => unknown) =>
    ipcMain.handle(name, (event, arg) => {
      if (
        event.sender !== win.webContents ||
        event.senderFrame !== win.webContents.mainFrame ||
        event.senderFrame.url !== page
      )
        throw new Error('Unknown frame')
      return fn(arg)
    })
  serve('snapshot', () => ({ ...hub.snapshot(), auth, previous: available(legacyRoot) }))
  serve('history', ({ key, limit }) => {
    try {
      return hub.history(key, limit)
    } catch {
      return { history: [], progress: [], answer: '' }
    }
  })
  serve('perform', command)
  createWindow()
  const image = nativeImage.createFromPath(join(here, 'tray.png')).resize({ width: 18, height: 18 })
  image.setTemplateImage(true)
  tray = new Tray(image)
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开工作台', click: show },
      { label: '退出 Codex Remote', click: () => app.quit() }
    ])
  )
  app.on('window-all-closed', () => {}) // The menu bar, bots and scheduler stay available.
  setInterval(maintain, 15000).unref()
  powerMonitor.on('resume', maintain)
  app.on('activate', show)
  app.on('second-instance', show)
  void check().then(maintain)
}
if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('before-quit', (e) => {
    if (leaving) return
    if (
      !leaving &&
      (hub?.pool.size || hub?.reports.busy) &&
      dialog.showMessageBoxSync({
        message: '仍有任务在执行，确定停止并退出？',
        buttons: ['继续运行', '停止并退出'],
        cancelId: 0
      }) !== 1
    ) {
      e.preventDefault()
      return
    }
    leaving = true
    cancelSetup()
    login?.close()
    hub?.shutdown()
  })
  app
    .whenReady()
    .then(start)
    .catch(() => {
      dialog.showErrorBox('Codex Remote', '无法打开本机数据。请确认应用拥有数据目录的读写权限。')
      app.exit(1)
    })
}
