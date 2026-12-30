import { _electron as electron } from 'playwright-core'
import { mkdtempSync, realpathSync, mkdirSync, rmSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { tmpdir } from 'node:os'
import assert from 'node:assert/strict'
const root = realpathSync(mkdtempSync(join(tmpdir(), 'remote-ui-')))
const project = join(root, 'TravelNotes')
mkdirSync(project)
const exe = process.argv[2]
const args = ['--user-data-dir=' + join(root, 'profile'), ...(exe ? [] : ['.'])]
const app = await electron.launch({
  executablePath: resolve(exe || 'node_modules/electron/dist/Electron.app/Contents/MacOS/Electron'),
  args,
  timeout: 22000
})
try {
  const page = await app.firstWindow({ timeout: 15000 })
  page.on('pageerror', (e) => console.error(e.message))
  page.setDefaultTimeout(7000)
  await page.getByText('从一个项目开始').waitFor()
  await page.screenshot({ path: 'build/empty.png' })
  await app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = (async () => ({ canceled: false, filePaths: [p] })) as any
  }, project)
  await page.locator('main').getByText('添加项目').click()
  await page.getByText('有什么要交给 Codex？').waitFor()
  const permissions = page.getByLabel('权限', { exact: true })
  assert.equal(await permissions.inputValue(), 'full')
  await permissions.selectOption('read')
  assert.equal(await permissions.inputValue(), 'read')
  await permissions.selectOption('write')
  assert.equal(await permissions.inputValue(), 'write')
  await page.getByText('连接', { exact: true }).click()
  await page.getByText('个人机器人', { exact: true }).waitFor()
  await page.getByText('管理登录', { exact: true }).waitFor({ timeout: 24000 })
  await page.screenshot({ path: 'build/first-setup.png' })
  await page.getByText('管理登录', { exact: true }).click()
  await page.getByText('使用 ChatGPT 登录').waitFor()
  await page.screenshot({ path: 'build/login.png' })
  await page.getByLabel('OpenAI API Key', { exact: true }).fill('not-actually-a-key')
  await page.getByText('验证并登录', { exact: true }).click()
  await page.getByRole('alert').getByText('请填写有效的 OpenAI API Key。').waitFor()
  assert.equal(await page.getByLabel('OpenAI API Key', { exact: true }).inputValue(), '')
  await page.getByRole('dialog').getByRole('button', { name: '关闭', exact: true }).last().click()
  assert.equal(await page.evaluate(async () => (await (window as any).remote.snapshot()).login), '已登录')
  await page.getByLabel('Codex 配置企业微信').waitFor()
  const migration = page.getByText('直接迁移', { exact: true })
  if ((await migration.count()) === 0) {
    await page.getByText('粘贴凭据', { exact: true }).click()
    await page.getByText('一次粘贴 Bot ID 和 Secret').waitFor()
    await page.screenshot({ path: 'build/setup.png' })
    await page.getByText('分别填写').click()
    await page.getByText('连接企业微信', { exact: true }).waitFor()
    await page.getByText('取消', { exact: true }).click()
  }
  console.log('PASS login management, invalid-key rollback, assistant entry')
  await page.getByText('任务', { exact: true }).first().click()
  await page.getByText('有什么要交给 Codex？').waitFor()
  assert.equal(await permissions.inputValue(), 'full')
  const status = await page.evaluate(async () => {
    const w = window as any
    const s = await w.remote.snapshot()
    return [s.projects.length, s.login, s.rooms.length, typeof w.require]
  })
  assert.equal(status[0], 1)
  assert.equal(status[2], 0)
  assert.equal(status[3], 'undefined')
  console.log('PASS desktop · fresh install, select project, settings, private renderer', status)
  await page.getByLabel('任务内容').fill('保留草稿')
  const close = () => app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
  const show = () =>
    app.evaluate(({ app }) => {
      app.emit('activate')
    })
  await close()
  await app.evaluate(async ({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    if (win.isVisible())
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(() => reject(Error('window was not hidden')), 3000)
        win.once('hide', () => {
          clearTimeout(t)
          resolve()
        })
      })
  })
  await show()
  assert.equal(await page.getByLabel('任务内容').inputValue(), '保留草稿')
  await page.getByLabel('任务内容').fill('')
  await page.locator('nav').getByText('每日汇报').click()
  assert(await page.getByText('保存并启用').isDisabled())
  assert(await page.getByText('仅在桌面试跑').isEnabled())
  await page.getByText('管理连接').click()
  const toggle = page.getByLabel('任务开始时显示终端')
  assert.equal(await toggle.isChecked(), false)
  await toggle.click()
  await page.locator('button[aria-label="任务开始时显示终端"][aria-checked="true"]').waitFor()
  if (process.env.TEST_CODEX === '1') {
    await toggle.click()
    await page.locator('nav').getByText('任务', { exact: true }).click()
    await page.getByLabel('任务内容').fill('请只回复 DESKTOP_OK。不要调用工具。')
    await page.getByLabel('发送', { exact: true }).click()
    await page
      .locator('.answer')
      .getByText('DESKTOP_OK', { exact: true })
      .first()
      .waitFor({ timeout: 100000 })
    const row = await page.evaluate(async () => (await (window as any).remote.snapshot()).rows[0])
    assert.equal(row.full, true)
    assert.equal(row.team, false)
    console.log('PASS real desktop task with default full access')
  }
  await Promise.all([page.waitForEvent('close'), close()])
  assert.equal(app.windows().length, 0)
  await show()
  const reopened = await app.firstWindow({ timeout: 8000 })
  await reopened.locator('nav').getByText('连接').click({ timeout: 5000 })
  assert.equal(await reopened.getByLabel('任务开始时显示终端').isChecked(), process.env.TEST_CODEX !== '1')
  console.log('PASS terminal persistence, draft protection, renderer release and recreation')
} finally {
  await app.close()
  rmSync(root, { recursive: true, force: true })
}
