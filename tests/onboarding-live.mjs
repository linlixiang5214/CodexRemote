import { Login } from '../dist/auth.js'
import { RPC } from '../dist/rpc.js'
import { plan, FeishuRegistration } from '../dist/setup.js'
import { mkdtempSync, rmSync } from 'node:fs'
import assert from 'node:assert/strict'
const dir = mkdtempSync('/private/tmp/codex-setup-')
try {
  const session = new Login(dir, (home) => new RPC('codex', dir, home))
  console.log('verified login', await session.verify())
  const result = await plan(new RPC('codex', dir, session.path), dir, 'wecom', true)
  console.log('setup turn', result)
  assert.equal(result.assisted, true)
  if (process.env.FEISHU_QR === '1') {
    const qr = new FeishuRegistration()
    const ticket = await qr.begin()
    assert.ok(ticket.image.startsWith('data:image/png;'))
    await new Promise((resolve) => setTimeout(resolve, ticket.wait + 100))
    assert.ok((await qr.poll()).wait > 0)
    qr.cancel()
    console.log('PASS live Feishu registration handshake, QR and pending poll; no sign-in performed')
  }
} finally {
  rmSync(dir, { recursive: true, force: true })
}
