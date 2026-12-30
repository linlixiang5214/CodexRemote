import { packager } from '@electron/packager'
import { join, resolve } from 'node:path'
import { rmSync, readFileSync, writeFileSync, mkdirSync, cpSync, readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
const config = JSON.parse(readFileSync('package.json', 'utf8'))
const dir = resolve('build/payload')
rmSync(dir, { recursive: true, force: true })
mkdirSync(dir, { recursive: true })
for (const f of ['package.json', 'package-lock.json']) cpSync(f, join(dir, f))
execFileSync('npm', ['ci', '--ignore-scripts', '--prefer-offline', '--no-audit', '--no-fund', '--omit=dev'], {
  cwd: dir,
  stdio: 'inherit'
})
rmSync(join(dir, 'package-lock.json'))
delete config.scripts
delete config.devDependencies
writeFileSync(join(dir, 'package.json'), JSON.stringify({ ...config, productName: 'Codex Remote 2' }))
for (const name of readdirSync('dist')) {
  if (
    !/^(?:app|auth|setup|bridge|coordination|feishu|hub|legacy|main|models|platform|progress|reports|rpc|store|team|types|voice|wecom)\.js$|^(?:preload\.cjs|main\.css|tray\.png|index\.html)$/.test(
      name
    )
  )
    continue
  cpSync(join('dist', name), join(dir, 'dist', name))
}
const version = JSON.parse(readFileSync('node_modules/electron/package.json', 'utf8')).version
const checksums = JSON.parse(readFileSync('node_modules/electron/checksums.json', 'utf8'))
const results = await packager({
  dir,
  platform: 'darwin',
  arch: 'universal',
  name: 'Codex Remote 2',
  appVersion: config.version,
  electronVersion: version,
  appBundleId: 'local.codex.remote.unified',
  appCategoryType: 'public.app-category.developer-tools',
  overwrite: true,
  icon: resolve('build/App.icns'),
  download: { checksums },
  out: resolve('build/package'),
  prune: false,
  asar: true,
  extendInfo: {
    LSMinimumSystemVersion: '14.0',
    NSDesktopFolderUsageDescription: '访问您选择的桌面项目。',
    NSDocumentsFolderUsageDescription: '访问您选择的文稿项目。'
  }
})
console.log('App bundle:', results[0])
