/**
 * The HAR layer: what a saved capture may contain, and the two canonicalisers that make a
 * sanitised HAR still replay a real session.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { test } from 'node:test'

import {
  PASSWORD_FIELD,
  REDACTED,
  redactRequestBody,
  redactSensitiveUrl,
  resolveNetworkConfig,
  sanitizeHar,
  validateHarPath,
  writeSanitizedHarAtomic,
} from '../src/core/har.ts'

/** The secrets one captured session carries; none of them may survive sanitisation. */
const COOKIE_VALUE = 'real123'
const BEARER = 'Bearer secret-jwt'
const API_KEY = 'k999'
const BODY_TOKEN = 'tok_abc'

type Header = { name: string; value: string }

/** One HAR entry with everything a real capture carries. */
function entry(options: {
  url?: string
  method?: string
  headers?: Header[]
  queryString?: { name: string; value: string }[]
  postData?: { mimeType: string; text: string; params?: { name: string; value: string }[] }
  responseHeaders?: Header[]
  content?: { mimeType: string; text: string; encoding?: string }
  cookies?: { name: string; value: string }[]
}): Record<string, unknown> {
  return {
    request: {
      method: options.method ?? 'GET',
      url: options.url ?? 'https://api.example.test/login',
      headers: options.headers ?? [],
      cookies: options.cookies ?? [],
      queryString: options.queryString ?? [],
      ...(options.postData === undefined ? {} : { postData: options.postData }),
    },
    response: {
      status: 200,
      headers: options.responseHeaders ?? [],
      cookies: [],
      content: options.content ?? { mimeType: 'text/html', text: '<html></html>' },
    },
  }
}

function har(entries: Record<string, unknown>[]): { log: { version: string; entries: unknown[] } } {
  return { log: { version: '1.2', entries } }
}

type SanitizedEntry = {
  request: { url: string; headers: Header[]; cookies: unknown[]; queryString: { name: string; value: string }[]; postData?: { text: string; params: { name: string; value: string }[] } }
  response: { headers: Header[]; cookies: unknown[]; content: { text: string; encoding?: string; size?: number } }
}

/** Read one sanitised entry with its real shape. */
function firstEntry(sanitized: unknown): SanitizedEntry {
  const entries = (sanitized as { log: { entries: unknown[] } }).log.entries
  const only = entries[0]
  assert.ok(only !== undefined)
  return only as SanitizedEntry
}

test('validateHarPath rejects archives, empty paths and NUL bytes, and expands a tilde', () => {
  assert.throws(() => validateHarPath(''), /non-empty/u)
  assert.throws(() => validateHarPath('   '), /non-empty/u)
  assert.throws(() => validateHarPath('a\u0000b.har'), /NUL/u)
  assert.throws(() => validateHarPath('/tmp/flow.zip'), /not \.zip/u)
  assert.throws(() => validateHarPath('/tmp/flow.ZIP'), /not \.zip/u)
  assert.equal(validateHarPath('/tmp/flow.har'), resolve('/tmp/flow.har'))
  const expanded = validateHarPath('~/mocks/flow.har')
  assert.ok(expanded.startsWith('/'), 'the tilde is expanded to an absolute path')
  assert.ok(expanded.endsWith(join('mocks', 'flow.har')))
})

test('cookies and credential headers are removed, harmless headers survive', () => {
  const input = har([
    entry({
      headers: [
        { name: 'Cookie', value: COOKIE_VALUE },
        { name: 'Authorization', value: BEARER },
        { name: 'X-Api-Key', value: API_KEY },
        { name: 'X-Auth-Token', value: 'tok' },
        { name: 'X-Tenant-Token', value: 'custom' },
        { name: 'Content-Type', value: 'application/json' },
        { name: 'Access-Control-Allow-Origin', value: '*' },
        { name: 'Sec-Fetch-Site', value: 'same-origin' },
      ],
      responseHeaders: [
        { name: 'Set-Cookie', value: `${COOKIE_VALUE}; HttpOnly` },
        { name: 'Cache-Control', value: 'no-store' },
      ],
    }),
  ])
  const { sanitized, stats } = sanitizeHar(input)
  const only = firstEntry(sanitized)
  // A credential header keeps its name (the request shape is preserved) and loses its value.
  assert.deepEqual(
    only.request.headers.map((header) => header.name.toLowerCase()),
    [
      'authorization',
      'x-api-key',
      'x-auth-token',
      'x-tenant-token',
      'content-type',
      'access-control-allow-origin',
      'sec-fetch-site',
    ],
  )
  assert.deepEqual(
    only.request.headers.slice(0, 4).map((header) => header.value),
    [REDACTED, REDACTED, REDACTED, REDACTED],
  )
  assert.equal(only.request.headers[4]?.value, 'application/json', 'a content type is not a credential')
  assert.deepEqual(only.request.headers.slice(5).map((header) => header.value), ['*', 'same-origin'])
  assert.deepEqual(only.response.headers.map((header) => header.name.toLowerCase()), ['cache-control'])
  assert.equal(stats.removedCookies, 2, 'the Cookie request header and the Set-Cookie response header')
  assert.equal(stats.redactedHeaders, 4, 'Authorization, X-Api-Key, X-Auth-Token and X-Tenant-Token')

  const raw = JSON.stringify(sanitized)
  assert.ok(!raw.includes(COOKIE_VALUE), 'the cookie value never reaches the sanitised file')
  assert.ok(!raw.includes('secret-jwt'))
  assert.ok(!raw.includes(API_KEY))
  assert.ok(raw.includes(REDACTED))
})

test('sensitive query parameters are redacted in both the URL and queryString', () => {
  const url = `https://api.example.test/data?page=2&api_key=${API_KEY}&q=hello`
  const input = har([
    entry({
      url,
      queryString: [
        { name: 'page', value: '2' },
        { name: 'api_key', value: API_KEY },
        { name: 'token', value: 'abc' },
        { name: 'q', value: 'hello' },
      ],
    }),
  ])
  const { sanitized, stats } = sanitizeHar(input)
  const only = firstEntry(sanitized)
  assert.ok(!only.request.url.includes(API_KEY), only.request.url)
  assert.ok(!only.request.url.includes('abc'), only.request.url)
  assert.ok(only.request.url.includes('page=2'), 'non-sensitive parameters keep their value')
  assert.ok(only.request.url.includes('q=hello'))
  assert.ok(only.request.url.includes('api_key=%5BREDACTED%5D'), only.request.url)
  assert.deepEqual(
    only.request.queryString.map((param) => `${param.name}=${param.value}`),
    ['page=2', `api_key=${REDACTED}`, `token=${REDACTED}`, 'q=hello'],
  )
  // Counted from the URL, which carries only `api_key`; `token` exists in queryString alone.
  assert.equal(stats.redactedQueryParams, 1)
})

test('a JSON body is redacted recursively, including base64 JSON response content', () => {
  const body = {
    user: 'alice',
    token: BODY_TOKEN,
    nested: { refreshToken: 'r1', keep: 1 },
    list: [{ [PASSWORD_FIELD]: 'pw' }],
  }
  const encoded = Buffer.from(JSON.stringify(body), 'utf8').toString('base64')
  const input = har([
    entry({
      method: 'POST',
      postData: { mimeType: 'application/json', text: JSON.stringify(body) },
      content: { mimeType: 'application/json', text: encoded, encoding: 'base64' },
    }),
  ])
  const { sanitized, stats } = sanitizeHar(input)
  const only = firstEntry(sanitized)
  const requestBody = JSON.parse(only.request.postData?.text ?? '{}') as Record<string, unknown>
  assert.equal(requestBody.token, REDACTED)
  assert.equal(requestBody.user, 'alice', 'a non-sensitive field is untouched')
  assert.deepEqual(requestBody.nested, { refreshToken: REDACTED, keep: 1 })
  assert.deepEqual(requestBody.list, [{ [PASSWORD_FIELD]: REDACTED }])
  assert.ok(!(only.request.postData?.text ?? '').includes(BODY_TOKEN))

  assert.equal(only.response.content.encoding, 'base64', 'the encoding marker is preserved')
  const decodedText = Buffer.from(only.response.content.text, 'base64').toString('utf8')
  const decoded = JSON.parse(decodedText) as Record<string, unknown>
  assert.equal(decoded.token, REDACTED)
  assert.equal(decoded.user, 'alice')
  assert.equal(
    only.response.content.size,
    Buffer.byteLength(decodedText, 'utf8'),
    'the declared size follows the rewritten content',
  )
  // Three in the request body and the same three again in the base64 response body.
  assert.equal(stats.redactedBodyFields, 6)
})

test('a form-urlencoded body has its sensitive fields masked', () => {
  const input = har([
    entry({
      method: 'POST',
      postData: {
        mimeType: 'application/x-www-form-urlencoded',
        text: `user=alice&${PASSWORD_FIELD}=hunter2&remember=1`,
        params: [
          { name: 'user', value: 'alice' },
          { name: PASSWORD_FIELD, value: 'hunter2' },
          { name: 'remember', value: '1' },
        ],
      },
    }),
  ])
  const { sanitized, stats } = sanitizeHar(input)
  const postData = firstEntry(sanitized).request.postData
  assert.ok(postData !== undefined)
  assert.equal(postData.text, `user=alice&${PASSWORD_FIELD}=%5BREDACTED%5D&remember=1`)
  assert.equal(postData.params.find((param) => param.name === PASSWORD_FIELD)?.value, REDACTED)
  assert.equal(postData.params.find((param) => param.name === 'user')?.value, 'alice')
  assert.equal(stats.redactedBodyFields, 1, 'the masked field is counted once, not twice')
})

test('high-confidence credential patterns are replaced in textual bodies', () => {
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ0ZXN0In0.ZmFrZXNpZ25hdHVyZQ'
  const basic = 'Basic dXNlcjpwYXNzd29yZA=='
  const apiKey = 'sk-test0123456789abcdefghij'
  const input = har([
    entry({
      content: {
        mimeType: 'text/plain',
        text: `auth: Bearer secret-token-value; basic ${basic}; jwt ${jwt}; key ${apiKey}`,
      },
    }),
  ])
  const { sanitized, stats } = sanitizeHar(input)
  const content = firstEntry(sanitized).response.content
  assert.ok(!content.text.includes('secret-token-value'), content.text)
  assert.ok(!content.text.includes('dXNlcjpwYXNzd29yZA'), content.text)
  assert.ok(!content.text.includes(jwt), content.text)
  assert.ok(!content.text.includes(apiKey), content.text)
  assert.ok(content.text.includes('Bearer [REDACTED]'))
  assert.ok(content.text.includes('Basic [REDACTED]'))
  assert.ok(content.text.includes('[REDACTED_JWT]'))
  assert.equal(stats.redactedPatterns, 4)
})

test('binary response bodies are left byte for byte intact', () => {
  const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString('base64')
  const input = har([
    entry({ content: { mimeType: 'image/png', text: png, encoding: 'base64' } }),
    entry({ content: { mimeType: 'text/css', text: '.a{background:url(bearer.png)}' } }),
    entry({ content: { mimeType: 'application/javascript', text: 'const t = "Bearer abcdefghijkl";' } }),
  ])
  const { sanitized } = sanitizeHar(input)
  const entries = (sanitized as { log: { entries: SanitizedEntry[] } }).log.entries
  assert.equal(entries[0]?.response.content.text, png)
  assert.equal(entries[1]?.response.content.text, '.a{background:url(bearer.png)}')
  assert.equal(
    entries[2]?.response.content.text,
    'const t = "Bearer abcdefghijkl";',
    'a bundle is never rewritten, or the replay would break',
  )
})

test('sanitizeHar does not mutate the document it was given', () => {
  const input = har([entry({ headers: [{ name: 'Authorization', value: BEARER }] })])
  const before = JSON.stringify(input)
  sanitizeHar(input)
  assert.equal(JSON.stringify(input), before)
})

test('a value that is not a HAR document is refused', () => {
  assert.throws(() => sanitizeHar({}), /not a HAR document/u)
  assert.throws(() => sanitizeHar(null), /not a HAR document/u)
})

test('writeSanitizedHarAtomic lands a fully sanitised file and leaves no temp file', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ux-audit-har-write-'))
  try {
    const rawPath = join(root, 'raw.har')
    const finalPath = join(root, 'nested', 'flow.har')
    writeFileSync(rawPath, JSON.stringify(har([
      entry({
        headers: [{ name: 'Authorization', value: BEARER }],
        url: `https://api.example.test/x?api_key=${API_KEY}`,
        content: { mimeType: 'application/json', text: JSON.stringify({ token: BODY_TOKEN }) },
      }),
    ])))
    const result = await writeSanitizedHarAtomic(rawPath, finalPath)
    assert.equal(result.path, finalPath)
    assert.equal(result.stats.entries, 1)
    const written = readFileSync(finalPath, 'utf8')
    for (const secret of ['secret-jwt', API_KEY, BODY_TOKEN]) {
      assert.ok(!written.includes(secret), `${secret} must not survive sanitisation`)
    }
    assert.ok(written.includes(REDACTED))
    assert.deepEqual(
      readdirSync(join(root, 'nested')).filter((name) => name.endsWith('.tmp')),
      [],
      'no staging file is left behind',
    )
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a corrupt capture fails loudly and never creates the target file', async () => {
  const root = mkdtempSync(join(tmpdir(), 'ux-audit-har-bad-'))
  try {
    const rawPath = join(root, 'raw.har')
    const finalPath = join(root, 'flow.har')
    writeFileSync(rawPath, '{not json')
    await assert.rejects(() => writeSanitizedHarAtomic(rawPath, finalPath), /not valid JSON/u)
    assert.throws(() => readFileSync(finalPath, 'utf8'))
    await assert.rejects(() => writeSanitizedHarAtomic(join(root, 'missing.har'), finalPath), /could not be read/u)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the replay canonicalisers reproduce exactly what sanitisation wrote', () => {
  // The HAR router compares URLs and POST bodies byte for byte, so the live request has to be
  // rewritten into the very same form the recorded one was stored in.
  const live = `https://api.example.test/x?page=2&api_key=${API_KEY}`
  const recordedUrl = har([entry({ url: live, queryString: [{ name: 'api_key', value: API_KEY }] })])
  const storedUrl = firstEntry(sanitizeHar(recordedUrl).sanitized).request.url
  assert.equal(redactSensitiveUrl(live), storedUrl)
  assert.equal(redactSensitiveUrl('https://api.example.test/plain?a=1'), 'https://api.example.test/plain?a=1')

  const liveBody = `{"user":  "alice", "token": "${BODY_TOKEN}"}`
  const recordedBody = har([entry({ method: 'POST', postData: { mimeType: 'application/json', text: liveBody } })])
  const storedBody = firstEntry(sanitizeHar(recordedBody).sanitized).request.postData?.text ?? ''
  assert.equal(redactRequestBody(liveBody, 'application/json'), storedBody)
  assert.ok(storedBody.includes(REDACTED))
  assert.ok(!storedBody.includes(BODY_TOKEN))
})

test('resolveNetworkConfig follows the networkPolicy matrix', () => {
  const dir = '/flows'
  assert.deepEqual(resolveNetworkConfig({ policy: 'none' }), { mode: 'live' })
  assert.deepEqual(resolveNetworkConfig({ policy: 'project-mock' }), { mode: 'live' })
  assert.deepEqual(resolveNetworkConfig({}), { mode: 'live' })

  const replay = resolveNetworkConfig({ policy: 'har-replay', flowHarFile: '../mocks/login.har', flowDir: dir })
  assert.equal(replay.mode, 'replay')
  assert.equal(replay.harPath, resolve(dir, '../mocks/login.har'))

  const explicitPath = resolveNetworkConfig({
    policy: 'har-replay',
    flowHarFile: '../mocks/login.har',
    flowDir: dir,
    explicitHarPath: '/abs/other.har',
  })
  assert.equal(explicitPath.harPath, resolve('/abs/other.har'), 'the explicit path wins')

  assert.deepEqual(resolveNetworkConfig({ policy: 'har-replay', explicitMode: 'live' }), { mode: 'live' })
  assert.equal(
    resolveNetworkConfig({ policy: 'har-replay', explicitMode: 'record', flowHarFile: 'a.har', flowDir: dir }).mode,
    'record',
  )
  assert.equal(resolveNetworkConfig({ explicitMode: 'replay', explicitHarPath: 'b.har' }).mode, 'replay')

  assert.throws(() => resolveNetworkConfig({ explicitMode: 'record' }), /needs a harPath/u)
  assert.throws(() => resolveNetworkConfig({ policy: 'har-replay' }), /needs a harPath/u)
  assert.throws(() => resolveNetworkConfig({ explicitMode: 'replay', explicitHarPath: 'x.zip' }), /not \.zip/u)
})

test('a credential in the page URL never survives through Referer, :path or Location', () => {
  const { sanitized } = sanitizeHar(har([
    entry({
      url: 'https://app.example.test/page?api_key=PAGEKEYVALUE',
      headers: [
        { name: ':path', value: '/api/items?api_key=PATHKEYVALUE' },
        { name: 'Referer', value: 'https://app.example.test/page?api_key=PAGEKEYVALUE' },
        { name: 'accept', value: 'application/json' },
      ],
      responseHeaders: [{ name: 'Location', value: 'https://app.example.test/next?api_key=LOCATIONKEY#top' }],
    }),
  ]))
  const written = JSON.stringify(sanitized)
  assert.doesNotMatch(written, /PAGEKEYVALUE|PATHKEYVALUE|LOCATIONKEY/u, 'no header may carry the key onward')
  const first = (sanitized as { log: { entries: { request: { headers: Header[] } }[] } }).log.entries[0]
  const byName = new Map(first?.request.headers.map((h) => [h.name.toLowerCase(), h.value]))
  assert.equal(byName.get(':path'), '/api/items?api_key=%5BREDACTED%5D', 'the path keeps its shape')
  assert.equal(byName.get('referer'), 'https://app.example.test/page?api_key=%5BREDACTED%5D')
  assert.equal(byName.get('accept'), 'application/json', 'an unrelated header is untouched')
  const location = (sanitized as { log: { entries: { response: { headers: Header[] } }[] } }).log.entries[0]
    ?.response.headers.find((h) => h.name === 'Location')?.value
  assert.equal(location, 'https://app.example.test/next?api_key=%5BREDACTED%5D#top', 'the fragment survives')
})

test('a redirect target is redacted the way the HAR router compares it', () => {
  const { sanitized } = sanitizeHar(har([
    {
      request: { method: 'GET', url: 'https://app.example.test/a', headers: [], cookies: [], queryString: [] },
      response: {
        status: 302,
        headers: [],
        cookies: [],
        redirectURL: 'https://app.example.test/b?token=REDIRSECRET',
        content: { mimeType: 'text/html', text: '' },
      },
    },
  ]))
  const written = JSON.stringify(sanitized)
  assert.doesNotMatch(written, /REDIRSECRET/u)
  const redirect = (sanitized as { log: { entries: { response: { redirectURL: string } }[] } }).log.entries[0]
    ?.response.redirectURL
  assert.equal(redirect, 'https://app.example.test/b?token=%5BREDACTED%5D')
})

test('userinfo in a URL is stripped, so a credential cannot ride in the authority', () => {
  assert.equal(redactSensitiveUrl('https://alice:S3cretPass@p.example.test/x'), 'https://p.example.test/x')
  const { sanitized } = sanitizeHar(har([
    entry({ url: 'https://alice:S3cretPass@p.example.test/x', headers: [] }),
  ]))
  assert.doesNotMatch(JSON.stringify(sanitized), /S3cretPass/u)
})

test('a pattern inside a non-sensitive postData.params value is still redacted', () => {
  const { sanitized } = sanitizeHar(har([
    entry({
      url: 'https://api.example.test/login',
      method: 'POST',
      postData: {
        mimeType: 'application/x-www-form-urlencoded',
        text: 'note=&other=x',
        params: [
          { name: 'note', value: 'key sk-abcdefghij0123456789ab in prose' },
          { name: 'other', value: 'x' },
        ],
      },
    }),
  ]))
  const params = (sanitized as {
    log: { entries: { request: { postData: { params: { name: string; value: string }[] } } }[] }
  }).log.entries[0]?.request.postData.params
  assert.equal(params?.find((p) => p.name === 'note')?.value, 'key [REDACTED] in prose')
  assert.equal(params?.find((p) => p.name === 'other')?.value, 'x')
})

test('recorded WebSocket frames cannot carry a token out of the capture', () => {
  const { sanitized } = sanitizeHar(har([
    {
      request: { method: 'GET', url: 'https://app.example.test/live', headers: [], cookies: [], queryString: [] },
      response: { status: 101, headers: [], cookies: [], content: { mimeType: 'text/plain', text: '' } },
      _webSocketMessages: [
        { type: 'send', time: 1, opcode: 1, data: '{"auth":"Bearer wssecretvalue1234"}' },
        { type: 'receive', time: 2, opcode: 1, data: '{"hello":"world"}' },
        { type: 'receive', time: 3, opcode: 2, data: 'not-an-object-frame' },
      ],
    },
  ]))
  const written = JSON.stringify(sanitized)
  assert.doesNotMatch(written, /wssecretvalue1234/u, 'routeFromHAR never replays frames, so a token here is pure leak')
  const frames = (sanitized as {
    log: { entries: { _webSocketMessages: { data: string }[] }[] }
  }).log.entries[0]?._webSocketMessages
  assert.equal(JSON.parse(frames?.[0]?.data ?? '{}').auth, 'Bearer [REDACTED]', 'the auth header is masked')
  assert.equal(frames?.[2]?.data, 'not-an-object-frame', 'a non-JSON frame is left alone')
})
