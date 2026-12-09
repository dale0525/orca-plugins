import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)
const SAFE_ENV_KEYS = ['PATH', 'HOME', 'TMPDIR', 'TMP', 'TEMP', 'LANG', 'LC_ALL', 'TZ']

function safeEnvironment(overrides = {}) {
  const environment = {}
  for (const key of SAFE_ENV_KEYS) {
    if (process.env[key] !== undefined) environment[key] = process.env[key]
  }
  return { ...environment, PYTHONNOUSERSITE: '1', PYTHONIOENCODING: 'utf-8', PYTHONDONTWRITEBYTECODE: '1', ...overrides }
}

function safeFailure(error) {
  const stderr = String(error?.stderr || '')
  const detail = stderr.split(/\r?\n/).find((line) => line.startsWith('h3-adapter:'))
  const message = detail
    ? detail.replace(/^h3-adapter:\s*/, '').replace(/(['":(\s]|^)(?:[A-Za-z]:[\\/]|\/)[^\s'"`,)]+/g, '$1[path]')
    : error?.code === 'ETIMEDOUT' || error?.killed
      ? 'Python bridge timed out'
      : 'Python bridge failed'
  const result = new Error(message, { cause: error })
  result.code = error?.code
  result.name = 'H3_PREFLIGHT'
  result.killed = error?.killed
  result.signal = error?.signal
  return result
}

export async function runPythonJson({ script, args = [], cwd, timeoutMs = 15000, env = {}, maxBuffer = 1024 * 1024 }) {
  if (typeof script !== 'string' || !script) throw new TypeError('python script is required')
  if (!Array.isArray(args) || args.some((value) => typeof value !== 'string')) throw new TypeError('python args must be strings')
  let stdout
  try {
    ({ stdout } = await execFileAsync('python3', [script, ...args], {
      cwd,
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      maxBuffer,
      env: safeEnvironment(env),
    }))
  } catch (error) {
    throw safeFailure(error)
  }
  const text = String(stdout || '').trim()
  if (!text) throw new Error('Python bridge returned empty stdout')
  let value
  try {
    value = JSON.parse(text)
  } catch (error) {
    throw new Error('Python bridge returned non-JSON stdout', { cause: error })
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Python bridge must return one JSON object')
  return value
}
