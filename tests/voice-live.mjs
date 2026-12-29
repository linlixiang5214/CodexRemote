// Local acceptance check for a built application on a Mac with Mandarin speech resources.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import assert from 'node:assert/strict'
const app = resolve(process.argv[2] || 'build/package/Codex Remote 2-darwin-universal/Codex Remote 2.app')
const { recognize: readVoice } = await import('../dist/voice.js')
const recognize = (data, signal) => readVoice(data, signal, join(app, 'Contents/Resources/VoiceTranscriber'))
const dir = mkdtempSync(join(tmpdir(), 'remote-test-'))
const signal = AbortSignal.timeout(100000)
try {
  const aiff = join(dir, 'sample.aiff'),
    wav = join(dir, 'sample.wav')
  execFileSync('/usr/bin/say', ['-v', 'Tingting', '-o', aiff, '请帮我查看当前工作目录，检查一下项目代码。'])
  execFileSync('/usr/bin/afconvert', ['-f', 'WAVE', '-d', 'LEI16@16000', '-c', '1', aiff, wav])
  const input = readFileSync(wav)
  const text = await recognize(input, signal)
  assert.match(text, /工作目录/)
  await assert.rejects(recognize(Buffer.from('not audio'), signal), /语音格式/)
  const silent = Buffer.from(input)
  const offset = silent.indexOf(Buffer.from('data'))
  assert.ok(offset > 0)
  silent.fill(0, offset + 8)
  await assert.rejects(recognize(silent, signal))
  console.log('PASS Mandarin speech, wrong format, silence')
} finally {
  rmSync(dir, { recursive: true, force: true })
}
