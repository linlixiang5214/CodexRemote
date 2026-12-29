import { execFile } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { promisify } from 'node:util'

export type Voice = { key: string; duration: number }
export const maxDuration = 120_000,
  maxBytes = 8 * 1024 * 1024
const messages = {
  unsupported: '此 Mac 需要 macOS 26 或更新版本和可用的普通话听写模型。',
  model: '普通话语音模型暂不可用。请检查 Mac 联网状态和系统听写设置后重试。',
  download: '下载飞书语音失败，请稍后重发，或检查机器人的消息资源权限。',
  duration: '请发一段不超过 2 分钟的语音。',
  size: '语音超过 8 MB，请分段发送。',
  format: '无法读取语音格式，请用飞书语音重发。',
  empty: '没有听清，请靠近麦克风重说或改发文字。',
  timeout: '语音转写超时。首次使用可能需要下载普通话模型，请稍后重试。',
  failed: '本机语音转写失败，请重发语音或改用文字。'
}
export class VoiceIssue extends Error {
  constructor(code: keyof typeof messages) {
    super(messages[code])
  }
}
export function voiceFormat(bytes: Buffer) {
  const head = bytes.toString('ascii', 0, 4)
  if (head === 'OggS' && bytes.subarray(0, 256).includes('OpusHead')) return 'opus'
  if (head === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WAVE') return 'wav'
  if (bytes.toString('ascii', 4, 8) === 'ftyp') return 'm4a'
  if (bytes.toString('ascii', 0, 3) === 'ID3' || (bytes[0] === 255 && (bytes[1] & 224) === 224)) return 'mp3'
  throw new VoiceIssue('format')
}
export function validateText(text: unknown) {
  if (typeof text !== 'string' || text.length > 5000 || !/[\p{L}\p{N}]/u.test(text))
    throw new VoiceIssue('empty')
  return text.replace(/[\u0000-\u001F\u007f]/g, ' ').trim()
}
const run = promisify(execFile)
const native = process.versions.electron
  ? join(process.resourcesPath, 'VoiceTranscriber')
  : fileURLToPath(new URL('../../../MacOS/VoiceTranscriber', import.meta.url))
export async function recognize(data: Buffer, signal: AbortSignal, executable = native) {
  if (data.length > maxBytes) throw new VoiceIssue('size')
  const ext = voiceFormat(data)
  signal.throwIfAborted()
  const dir = await mkdtemp('/private/tmp/feishu-voice-')
  try {
    const path = join(dir, 'input.' + ext)
    await writeFile(path, data, { mode: 0o600, flag: 'wx', signal })
    const { stdout } = await run(executable, [path], {
      encoding: 'utf8',
      signal,
      timeout: 90_000,
      maxBuffer: 65536,
      killSignal: 'SIGKILL'
    })
    const r = JSON.parse(stdout)
    if (r.error) throw new VoiceIssue(Object.hasOwn(messages, r.error) ? r.error : 'failed')
    return validateText(r.text)
  } catch (e: any) {
    if (e instanceof VoiceIssue) throw e
    throw new VoiceIssue(e?.killed || signal.aborted ? 'timeout' : 'failed')
  } finally {
    await rm(dir, { force: true, recursive: true })
  }
}
