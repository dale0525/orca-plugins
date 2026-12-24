import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  addressScope,
  allowedHosts,
  isAllowedOrigin,
  isHostAllowed,
  isLocalOnlyRoute,
  isLoopbackAddress,
  listMobileAddresses,
  resolveRemoteAddress,
} from '../src/mobile-network.ts'

type Iface = {
  address: string
  netmask: string
  family: string
  mac: string
  internal: boolean
  cidr: string | null
}

function iface(address: string, internal = false): Iface {
  return { address, netmask: '255.255.255.0', family: 'IPv4', mac: '00:00:00:00:00:00', internal, cidr: `${address}/24` }
}

const INTERFACES = {
  lo0: [iface('127.0.0.1', true)],
  en0: [iface('192.168.1.20')],
  en1: [iface('192.168.1.20')],
  utun3: [iface('100.101.102.103')],
  docker0: [iface('172.17.0.1')],
  vethabc: [iface('172.18.0.1')],
  'br-123': [iface('172.19.0.1')],
  vmnet1: [iface('192.168.56.1')],
  llw0: [iface('169.254.1.2')],
}

test('listMobileAddresses keeps LAN and Tailscale IPv4 addresses, filters virtual/link-local and dedupes', () => {
  const addresses = listMobileAddresses(INTERFACES as never, 41744)
  assert.deepEqual(
    addresses.map((entry) => entry.url),
    ['http://100.101.102.103:41744', 'http://192.168.1.20:41744'],
  )
  assert.equal(addresses[0]?.kind, 'tailscale')
  assert.equal(addresses[1]?.kind, 'lan')
  assert.equal(addresses[1]?.label, 'en0')
  assert.equal(addresses.some((entry) => entry.url.includes('169.254')), false)
  assert.equal(addresses.some((entry) => entry.url.includes('172.17')), false)
  assert.equal(addresses.some((entry) => entry.url.includes('0.0.0.0')), false)
  assert.deepEqual(listMobileAddresses({}, 41744), [])
  assert.deepEqual(listMobileAddresses(undefined, 41744), [])
})

test('listMobileAddresses marks a tailscale-named interface as tailscale and uses the given port', () => {
  const addresses = listMobileAddresses(
    { tailscale0: [iface('192.168.50.2')], en0: [iface('10.0.0.8')] } as never,
    43100,
  )
  assert.equal(addresses[0]?.kind, 'tailscale')
  assert.equal(addresses[0]?.url, 'http://192.168.50.2:43100')
  assert.equal(addresses[1]?.kind, 'lan')
})

test('loopback detection covers IPv4, IPv6 and IPv4-mapped loopback', () => {
  for (const address of [
    '127.0.0.1',
    '127.9.9.9',
    '::1',
    '::ffff:127.0.0.1',
    '::ffff:127.9.9.9',
    '0:0:0:0:0:0:0:1',
  ]) {
    assert.equal(isLoopbackAddress(address), true, address)
  }
  for (const address of [
    '192.168.1.20',
    '::ffff:192.168.1.20',
    '100.64.0.1',
    '127.evil',
    '127.0.0.1.evil',
    '127.0.0.256',
    '127.1.2',
    '127.',
    '::ffff:127.999.1.1',
    '::ffff:127.evil',
    '::2',
    '0:0:0:0:0:0:0:2',
    '',
    undefined,
  ]) {
    assert.equal(isLoopbackAddress(address), false, String(address))
  }
  assert.equal(addressScope('127.0.0.1'), 'loopback')
  assert.equal(addressScope('127.evil'), 'remote')
  assert.equal(addressScope('192.168.1.20'), 'remote')
  assert.equal(resolveRemoteAddress({ socket: { remoteAddress: '::ffff:127.0.0.1' } }), '::ffff:127.0.0.1')
})

test('allowedHosts and isHostAllowed accept loopback, live IPv4, hostname and *.ts.net with or without ports', () => {
  const hosts = allowedHosts(41744, {
    interfaces: { en0: [iface('192.168.1.20')] } as never,
    hostname: 'My-Mac',
    extraHosts: ['custom.lan:1234'],
  })
  assert.ok(hosts.has('127.0.0.1'))
  assert.ok(hosts.has('localhost'))
  assert.ok(hosts.has('[::1]'))
  assert.ok(hosts.has('192.168.1.20'))
  assert.ok(hosts.has('my-mac'))
  assert.ok(hosts.has('my-mac.local'))
  assert.equal(hosts.has('*.ts.net'), false, 'the wildcard literal is never an exact host')
  assert.ok(hosts.has('custom.lan'))
  for (const host of [
    '127.0.0.1:41744',
    'localhost:41744',
    '[::1]:41744',
    '192.168.1.20:41744',
    'my-mac.local:41744',
    'my-mac.tail1234.ts.net',
    'my-mac.tail1234.ts.net:41744',
    'custom.lan:41744',
  ]) {
    assert.equal(isHostAllowed(host, hosts, 41744), true, host)
  }
  assert.equal(isHostAllowed('evil.com', hosts, 41744), false)
  assert.equal(isHostAllowed('127.0.0.1:9999', hosts, 41744), false)
  assert.equal(isHostAllowed('192.168.1.20:443', hosts, 41744), true)
  assert.equal(isHostAllowed('192.168.1.20:80', hosts, 41744), true)
  assert.equal(isHostAllowed('', hosts, 41744), false)
  // Omitting the port argument still enforces the listener/default ports on `host:port` headers.
  assert.equal(isHostAllowed('127.0.0.1:41744', hosts), true)
  assert.equal(isHostAllowed('127.0.0.1:9999', hosts), false)
  assert.equal(isHostAllowed('my-mac.tail1234.ts.net:41744', hosts), true)
  assert.equal(isHostAllowed('my-mac.tail1234.ts.net:9999', hosts), false)
  assert.equal(isHostAllowed('my-mac.tail1234.ts.net:443', hosts), true)
  // Malformed wildcard / DNS-label hostnames never match the `*.ts.net` rule.
  for (const host of [
    '..ts.net',
    '*.ts.net',
    '*.ts.net:41744',
    'x.ts.net.evil.com',
    'a..ts.net',
    '-bad.ts.net',
    'bad-.ts.net',
  ]) {
    assert.equal(isHostAllowed(host, hosts, 41744), false, host)
  }
  for (const host of ['a.ts.net', 'my-mac.tail1234.ts.net']) {
    assert.equal(isHostAllowed(host, hosts, 41744), true, host)
  }
})

test('isAllowedOrigin accepts http and https origins for allowed hosts, including portless Tailscale', () => {
  const options = {
    interfaces: { en0: [iface('192.168.1.20')] } as never,
    hostname: 'my-mac',
  }
  for (const origin of [
    'http://127.0.0.1:41744',
    'http://192.168.1.20:41744',
    'https://192.168.1.20:41744',
    'http://192.168.1.20',
    'https://my-mac.tail1234.ts.net',
    'http://my-mac.tail1234.ts.net',
    'https://my-mac.tail1234.ts.net:443',
  ]) {
    assert.equal(isAllowedOrigin(origin, 41744, options), true, origin)
  }
  for (const origin of [
    'http://evil.com',
    'https://192.168.1.20:9999',
    'null',
    'ftp://192.168.1.20',
    '',
    'javascript:alert(1)',
    'http://evil@192.168.1.20:41744',
    'http://192.168.1.20:41744/',
    'http://192.168.1.20:41744/foo',
    'http://192.168.1.20:41744?x=1',
    'http://192.168.1.20:41744#hash',
    'https://*.ts.net',
    'http://my-mac.tail1234.ts.net:443',
    'https://my-mac.tail1234.ts.net:80',
    'http://..ts.net',
    'https://x.ts.net.evil.com',
  ]) {
    assert.equal(isAllowedOrigin(origin, 41744, options), false, origin)
  }
  for (const origin of [
    'http://my-mac.tail1234.ts.net:80',
    'https://my-mac.tail1234.ts.net:443',
  ]) {
    assert.equal(isAllowedOrigin(origin, 41744, options), true, origin)
  }
})

test('isLocalOnlyRoute covers every local-only pathname and every method including HEAD', () => {
  const paths = [
    '/api/settings',
    '/api/settings/',
    '/api/agent-clis',
    '/api/agent-clis/pi',
    '/api/open',
    '/api/openNode',
    '/api/focus',
    '/api/focus/abc',
    '/api/board/open',
    '/api/select-chat',
  ]
  for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) {
    for (const path of paths) {
      assert.equal(isLocalOnlyRoute(method, path), true, `${method} ${path}`)
    }
  }
  for (const path of ['/api/snapshot', '/api/todo', '/api/card/x/move', '/api/settings-extra', '/']) {
    assert.equal(isLocalOnlyRoute('GET', path), false, path)
  }
  for (const path of ['/API/SETTINGS', '/Api/Agent-Clis/pi', '/API/Board/Open', '/API/Select-Chat']) {
    assert.equal(isLocalOnlyRoute('GET', path), true, path)
  }
})
