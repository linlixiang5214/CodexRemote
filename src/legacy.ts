import { lstatSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFile, spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { Notice } from './coordination.js'
import { validId } from './platform.js'
import { platforms, type IM } from './types.js'
import type { Owner } from './store.js'

const sources = {
  feishu: ['FeishuCodexRemote', 'settings.json', 'local.feishu.codex.remote.secret.v1.5.0.9'],
  wecom: ['WeComCodex', 'state.json', 'local.wecom.codex.bot']
} as const
function fileFor(root: string, im: IM) {
  const [dir, name] = sources[im]
  const file = join(root, dir, name)
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.size > 1048576 || !lstatSync(join(root, dir)).isDirectory()) throw Error()
  return file
}
export function available(root: string) {
  return platforms.filter((im) => {
    try {
      return !!fileFor(root, im)
    } catch {
      return false
    }
  })
}
// Discovery only checks for the settings file. Reading IDs requires a local action.
export function legacy(root: string, im: IM) {
  try {
    const saved = JSON.parse(readFileSync(fileFor(root, im), 'utf8'))
    const app = im === 'feishu' ? saved.app : saved.bot
    const items = im === 'feishu' ? saved.projects : [saved.folder]
    if (
      !Array.isArray(items) ||
      typeof app !== 'string' ||
      !(im === 'feishu' ? /^cli_[\w]{5,80}$/ : /^aib[\w-]{8,150}$/).test(app)
    )
      throw Error()
    return {
      app,
      paths: items.filter((p: unknown): p is string => typeof p === 'string' && p.startsWith('/')).slice(0, 3)
    }
  } catch {
    throw new Notice('找不到可用的旧版设置，请使用其他接入方式。')
  }
}
function pairing(root: string, im: IM, app: string): Owner | undefined {
  try {
    if (im === 'wecom') {
      const data = JSON.parse(readFileSync(fileFor(root, im), 'utf8'))
      return data.bot === app && validId(data.owner)
        ? { user: data.owner, chat: data.owner, tenant: app }
        : undefined
    }
    const path = join(root, sources.feishu[0], app + '.sqlite')
    if (!lstatSync(path).isFile()) return
    const db = new DatabaseSync(path, { readOnly: true })
    try {
      const row = db.prepare("SELECT v FROM meta WHERE k='owner'").get()
      if (!row) return
      const { user, chat, tenant } = JSON.parse(String(row.v))
      if ([user, chat, tenant].every(validId)) return { user, chat, tenant }
    } finally {
      db.close()
    }
  } catch {}
}
// Scope each lookup to the old app's exact service and account. Never include stderr,
// the Keychain result or the previous owner in IPC responses.
function keychain(service: string, app: string) {
  return new Promise<string>((resolve, reject) => {
    execFile(
      '/usr/bin/security',
      ['find-generic-password', '-s', service, '-a', app, '-w'],
      {
        timeout: 60000,
        maxBuffer: 4096
      },
      (err, value) => {
        if (err || !value.trim()) reject(new Notice('未取得旧版密钥。请允许钥匙串访问，或改用已有凭据。'))
        else resolve(value.trim())
      }
    )
  })
}
export async function migrate(root: string, im: IM, lookup = keychain) {
  const { app } = legacy(root, im)
  const owner = pairing(root, im, app)
  const secret = await lookup(sources[im][2], app)
  return { app, secret, owner }
}

export function legacyRunning(im: IM) {
  const id = im === 'feishu' ? 'local.feishu.codex.remote' : 'local.wecom.codex.bridge'
  return /^ASN:/.test(
    spawnSync('/usr/bin/lsappinfo', ['find', 'bundleid=' + id], {
      encoding: 'utf8',
      timeout: 1500
    }).stdout?.trim() || ''
  )
}
