import { build } from 'esbuild'
import { copyFileSync, mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
mkdirSync('dist', { recursive: true })
mkdirSync('build', { recursive: true })
for (const f of ['main.css', 'index.html']) copyFileSync('ui/' + f, 'dist/' + f)
for (const f of ['guide.html']) if (existsSync('docs/' + f)) copyFileSync('docs/' + f, 'dist/' + f)
await build({
  entryPoints: ['src/preload.ts'],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  external: ['electron'],
  outfile: 'dist/preload.cjs'
})
const front = {
  bundle: true,
  platform: 'browser' as const,
  jsx: 'automatic' as const,
  minify: true,
  define: { 'process.env.NODE_ENV': '"production"' }
}
const browserCode = await build({
  ...front,
  entryPoints: ['ui/start.tsx'],
  outfile: 'dist/app.js',
  metafile: true
})
writeFileSync('build/browser-inputs.json', JSON.stringify(Object.keys(browserCode.metafile!.inputs)))
if (existsSync('ui/demo.tsx')) {
  const js = (await build({ ...front, entryPoints: ['ui/demo.tsx'], write: false })).outputFiles[0].text
  const html = readFileSync('ui/index.html', 'utf8')
    .replace(/<meta http-equiv=.*\n/, '')
    .replace(
      '<link rel="stylesheet" href="main.css">',
      () => '<style>' + readFileSync('ui/main.css', 'utf8') + '</style>'
    )
    .replace(
      '<script src="app.js"></script>',
      () => '<script>' + js.replaceAll('</script', '<\\/script') + '</script>'
    )
  writeFileSync('build/工作台演示.html', html)
}
if (!existsSync('build/App.icns') || !existsSync('build/tray.png')) {
  // Rasterize the exact Lucide Waypoints mark used by the app at native icon sizes.
  const browser = await chromium.launch({ channel: 'chrome', headless: true })
  try {
    const page = await browser.newPage()
    const { createElement } = await import('react')
    const { renderToStaticMarkup } = await import('react-dom/server')
    const { Waypoints } = await import('lucide-react')
    const mark = (size: number, color: string) =>
      renderToStaticMarkup(createElement(Waypoints, { size, color, strokeWidth: 2.1 }))
    await page.setContent(
      '<style>body{margin:0}#mark{width:36px;height:36px}</style><div id="mark">' + mark(36, 'black') + '</div>'
    )
    await page.locator('#mark').screenshot({ omitBackground: true, path: 'build/tray.png' })
    mkdirSync('build/App.iconset', { recursive: true })
    const sizes = [16, 32, 128, 256, 512]
    for (const size of sizes)
      for (const scale of [1, 2]) {
        const w = size * scale
        await page.setContent(
          '<style>body{margin:0}#mark{display:grid;place-items:center;width:' +
            w +
            'px;height:' +
            w +
            'px}i{background:linear-gradient(155deg,#29b997,#076656 75%);box-shadow:0 ' +
            w * 0.012 +
            'px ' +
            w * 0.02 +
            'px #002f2528;border-radius:23%;width:82%;height:82%;display:grid;place-items:center}</style><div id="mark"><i>' +
            mark(w * 0.55, 'white') +
            '</i></div>'
        )
        await page
          .locator('#mark')
          .screenshot({
            omitBackground: true,
            path: 'build/App.iconset/icon_' + size + 'x' + size + (scale === 2 ? '@2x' : '') + '.png'
          })
      }
    execFileSync('iconutil', ['--convert', 'icns', 'build/App.iconset'])
  } finally {
    await browser.close()
  }
}
copyFileSync('build/tray.png', 'dist/tray.png')
