import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join } from 'node:path'
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
const inputs: string[] = JSON.parse(readFileSync('build/browser-inputs.json', 'utf8'))
for (const [path, meta] of Object.entries<any>(lock.packages)) {
  if (!path || (meta.dev && !inputs.some((f) => f.startsWith(path + '/')))) continue
  if (!existsSync(path)) continue
  const pkg = JSON.parse(readFileSync(join(path, 'package.json'), 'utf8'))
  console.log('\n\n' + pkg.name + ' ' + pkg.version + ' — ' + String(pkg.license || '') + '\n')
  const files = readdirSync(path).filter((s) => /^(licen[cs]e|notice|copyright)(\.|$)/i.test(s))
  for (const file of files)
    try {
      console.log(readFileSync(join(path, file), 'utf8'))
    } catch {}
}
