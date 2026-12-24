// Pure mobile-network discovery and Host/Origin hygiene helpers. Nothing here caches the host's
// interfaces: every snapshot and every HTTP request re-enumerates live state so a Wi-Fi or
// Tailscale address change shows up without restarting Orca.
import { hostname as osHostname, networkInterfaces as osNetworkInterfaces } from 'node:os'
import type { NetworkInterfaceInfo } from 'node:os'

export type MobileAddressKind = 'lan' | 'tailscale'
export type MobileAddress = { url: string; kind: MobileAddressKind; label: string }

export type InterfacesMap = NodeJS.Dict<NetworkInterfaceInfo[]>

export type AllowedHostsOptions = {
  interfaces?: InterfacesMap
  hostname?: string
  extraHosts?: string[]
}

export const DEFAULT_MOBILE_WEB_PORT = 41744

/** Virtual interfaces that never carry a phone-reachable address. */
const VIRTUAL_INTERFACE = /^(?:docker|veth|br-|vmnet|vboxnet|llw|awdl|bridge)/i
const TAILSCALE_INTERFACE = /(?:tailscale|^ts\d+|utun)/i
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/

function ipv4Octets(address: string): [number, number, number, number] | null {
  const match = IPV4.exec(address.trim())
  if (!match) return null
  const octets = [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4])] as [
    number,
    number,
    number,
    number,
  ]
  if (octets.some((octet) => !Number.isInteger(octet) || octet < 0 || octet > 255)) return null
  return octets
}

/** Whether an address belongs to the 100.64.0.0/10 CGNAT range Tailscale hands out. */
export function isTailscaleCgnat(address: string): boolean {
  const octets = ipv4Octets(address)
  if (!octets) return false
  return octets[0] === 100 && octets[1] >= 64 && octets[1] <= 127
}

function isPrivateIpv4(address: string): boolean {
  const octets = ipv4Octets(address)
  if (!octets) return false
  const [a, b] = octets
  if (a === 10) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  return false
}

/** Every IPv4 address a phone on the LAN or Tailscale tailnet can use to reach this host. */
export function listMobileAddresses(
  interfaces: InterfacesMap | undefined | null,
  port: number = DEFAULT_MOBILE_WEB_PORT,
): MobileAddress[] {
  const safePort = Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_MOBILE_WEB_PORT
  const found: { address: string; kind: MobileAddressKind; label: string; order: number }[] = []
  for (const [rawName, infos] of Object.entries(interfaces ?? {})) {
    const name = (rawName ?? '').trim()
    if (VIRTUAL_INTERFACE.test(name)) continue
    for (const info of infos ?? []) {
      const family = String((info as { family?: unknown }).family ?? '')
      if (family !== 'IPv4' && family !== '4') continue
      if ((info as { internal?: unknown }).internal === true) continue
      const address = String((info as { address?: unknown }).address ?? '').trim()
      const octets = ipv4Octets(address)
      if (!octets) continue
      if (octets[0] === 0 || octets[0] === 127) continue
      if (octets[0] === 169 && octets[1] === 254) continue
      const tailscale = isTailscaleCgnat(address) || TAILSCALE_INTERFACE.test(name)
      const kind: MobileAddressKind = tailscale ? 'tailscale' : 'lan'
      const label = name.length > 0 ? name : tailscale ? 'Tailscale' : '局域网'
      // Prefer Tailscale, then `en*` Wi-Fi/Ethernet, then anything else; private LAN next.
      const order = tailscale ? 0 : /^en/i.test(name) ? 1 : isPrivateIpv4(address) ? 2 : 3
      found.push({ address, kind, label, order })
    }
  }
  found.sort(
    (left, right) =>
      left.order - right.order ||
      left.label.localeCompare(right.label) ||
      left.address.localeCompare(right.address),
  )
  const seen = new Set<string>()
  const addresses: MobileAddress[] = []
  for (const entry of found) {
    if (seen.has(entry.address)) continue
    seen.add(entry.address)
    addresses.push({
      url: `http://${entry.address}:${safePort}`,
      kind: entry.kind,
      label: entry.label,
    })
  }
  return addresses
}

/** Whether a remote address is a loopback peer (IPv4 127/8, IPv6 ::1, or IPv4-mapped ::ffff:127.x). */
export function isLoopbackAddress(address: string | undefined | null): boolean {
  let value = (address ?? '').trim().toLowerCase()
  if (value.length === 0) return false
  if (value === '::1' || value === '0:0:0:0:0:0:0:1') return true
  if (value.startsWith('::ffff:')) value = value.slice('::ffff:'.length)
  const octets = ipv4Octets(value)
  return octets !== null && octets[0] === 127
}

/** The default remote address seam; tests override it via deps.resolveRemoteAddress. */
export function resolveRemoteAddress(request: {
  socket?: { remoteAddress?: string | null }
  connection?: { remoteAddress?: string | null }
}): string {
  return String(request.socket?.remoteAddress ?? request.connection?.remoteAddress ?? '').trim()
}

export type RequestScope = 'loopback' | 'remote'

export function addressScope(address: string | undefined | null): RequestScope {
  return isLoopbackAddress(address) ? 'loopback' : 'remote'
}

export function normalizeHostname(value: string): string {
  let host = value.trim().toLowerCase()
  if (host.endsWith('.')) host = host.slice(0, -1)
  return host
}

const TAILSCALE_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.ts\.net$/i

function addHost(set: Set<string>, host: string, port: number): void {
  const normalized = normalizeHostname(host)
  if (normalized.length === 0) return
  set.add(normalized)
  set.add(`${normalized}:${port}`)
}

/**
 * The Host header values accepted for this listener: loopback names, every live IPv4 address, the
 * host name and `<hostname>.local`, any `*.ts.net` MagicDNS name, plus optional extra hosts. Both
 * bare hosts (reverse-proxied 80/443) and `host:port` spellings are present.
 */
export function allowedHosts(port: number, options: AllowedHostsOptions = {}): Set<string> {
  const safePort = Number.isInteger(port) && port >= 1 && port <= 65535 ? port : DEFAULT_MOBILE_WEB_PORT
  const hosts = new Set<string>()
  addHost(hosts, '127.0.0.1', safePort)
  addHost(hosts, 'localhost', safePort)
  addHost(hosts, '[::1]', safePort)
  addHost(hosts, '::1', safePort)
  const hostname = normalizeHostname(options.hostname ?? osHostname())
  if (hostname.length > 0) {
    addHost(hosts, hostname, safePort)
    addHost(hosts, `${hostname}.local`, safePort)
  }
  const interfaces = options.interfaces ?? osNetworkInterfaces()
  for (const infos of Object.values(interfaces)) {
    for (const info of infos ?? []) {
      const family = String((info as { family?: unknown }).family ?? '')
      if (family !== 'IPv4' && family !== '4') continue
      const address = String((info as { address?: unknown }).address ?? '').trim()
      if (address.length === 0) continue
      addHost(hosts, address, safePort)
    }
  }
  for (const raw of options.extraHosts ?? []) {
    let value = (raw ?? '').trim().toLowerCase()
    if (value.length === 0) continue
    if (value.includes('://')) {
      try {
        const parsed = new URL(value)
        value = parsed.hostname
      } catch {
        continue
      }
    }
    // An explicit extra host may carry a port; keep its host name and add this listener's port.
    const parsedHost = splitHostHeader(value)
    if (parsedHost.hostname.length > 0) addHost(hosts, parsedHost.hostname, safePort)
  }
  // Tailscale MagicDNS hostnames (`<machine>.<tailnet>.ts.net`) are matched separately by a strict
  // DNS-label regex in hostnameMatchesAllowed; never put the literal `*.ts.net` in this exact set.
  return hosts
}

export function splitHostHeader(raw: string): { hostname: string; port: string | null } {
  let value = normalizeHostname(raw)
  if (value.startsWith('[')) {
    const close = value.indexOf(']')
    if (close > 0) {
      const host = value.slice(0, close + 1)
      const rest = value.slice(close + 1)
      const port = rest.startsWith(':') ? rest.slice(1) : null
      return { hostname: host, port: port && /^\d+$/.test(port) ? port : null }
    }
  }
  const firstColon = value.indexOf(':')
  if (firstColon > 0 && firstColon === value.lastIndexOf(':')) {
    const portPart = value.slice(firstColon + 1)
    if (/^\d+$/.test(portPart)) {
      return { hostname: value.slice(0, firstColon), port: portPart }
    }
  }
  return { hostname: value, port: null }
}

function hostnameMatchesAllowed(hostname: string, allowed: ReadonlySet<string>): boolean {
  const host = normalizeHostname(hostname)
  if (host.length === 0) return false
  // A wildcard is never a literal hostname; reject it before any exact-set lookup.
  if (host.includes('*')) return false
  if (allowed.has(host)) return true
  // Also accept the unbracketed IPv6 loopback when allowed carries the bracketed Host-header form.
  if (host.startsWith('[') && host.endsWith(']') && allowed.has(host.slice(1, -1))) return true
  if (!host.startsWith('[') && allowed.has(`[${host}]`)) return true
  return TAILSCALE_HOST.test(host)
}

/** The listener port encoded in an allowed-host set (from its loopback entries), if any. */
function portFromAllowedSet(allowed: ReadonlySet<string>): number | undefined {
  for (const entry of allowed) {
    const match = /^(?:127\.0\.0\.1|localhost|\[::1\]):(\d+)$/.exec(entry)
    if (match) {
      const value = Number(match[1])
      if (Number.isInteger(value) && value >= 1 && value <= 65535) return value
    }
  }
  return undefined
}

/** Whether a Host header is allowed for a listener on `port` (defaults to the set's own port). */
export function isHostAllowed(
  hostHeader: string | undefined | null,
  allowed: ReadonlySet<string>,
  port?: number,
): boolean {
  const raw = (hostHeader ?? '').trim()
  if (raw.length === 0) return false
  const normalized = normalizeHostname(raw)
  if (normalized.includes('*')) return false
  if (allowed.has(normalized)) return true
  const parsed = splitHostHeader(raw)
  if (parsed.port !== null) {
    const listenerPort =
      port !== undefined && Number.isInteger(port) ? port : portFromAllowedSet(allowed)
    if (listenerPort !== undefined) {
      const portOk =
        parsed.port === String(listenerPort) || parsed.port === '80' || parsed.port === '443'
      if (!portOk) return false
    } else if (!allowed.has(`${parsed.hostname}:${parsed.port}`)) {
      return false
    }
  }
  return hostnameMatchesAllowed(parsed.hostname, allowed)
}

/**
 * Whether a browser `Origin` header names an allowed host on this listener. Both `http://` and
 * `https://` are accepted (Tailscale Serve terminates HTTPS and forwards plain HTTP to us); the
 * port may be omitted for 80/443 or match the listener port.
 */
export function isAllowedOrigin(
  origin: string | undefined | null,
  port: number,
  options: AllowedHostsOptions = {},
): boolean {
  const raw = (origin ?? '').trim()
  if (raw.length === 0 || raw.toLowerCase() === 'null') return false
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    return false
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false
  // Require a bare origin: reject userinfo, paths, queries, hashes and trailing slashes. URL strips
  // the protocol's default port, so an explicitly written default port is the one canonical spelling.
  const defaultPort = parsed.protocol === 'http:' ? '80' : '443'
  const canonical =
    parsed.origin === raw ||
    (parsed.port === '' && raw === `${parsed.protocol}//${parsed.host}:${defaultPort}`)
  if (!canonical) return false
  const originPort = parsed.port
  if (parsed.protocol === 'http:') {
    if (originPort !== '' && originPort !== '80' && originPort !== String(port)) return false
  } else if (originPort !== '' && originPort !== '443' && originPort !== String(port)) {
    return false
  }
  const hosts = allowedHosts(port, options)
  return hostnameMatchesAllowed(parsed.hostname, hosts)
}

const LOCAL_ONLY_EXACT = ['/api/settings', '/api/board/open', '/api/select-chat'] as const
const LOCAL_ONLY_PREFIXES = ['/api/agent-clis', '/api/open', '/api/focus'] as const

/**
 * Routes that must only ever be reachable from the machine running Orca. The decision is by
 * pathname alone, for every HTTP method (HEAD included), and is re-checked inside the handler.
 */
export function isLocalOnlyRoute(_method: string | undefined, pathname: string): boolean {
  let path = (pathname ?? '').trim().split('?')[0]!.split('#')[0]!.toLowerCase()
  if (path.length === 0) return false
  if (!path.startsWith('/')) path = `/${path}`
  // Normalise duplicate slashes and a trailing slash so `/api/settings/` cannot slip past.
  path = path.replace(/\/{2,}/g, '/').replace(/\/+$/, '') || '/'
  if (LOCAL_ONLY_EXACT.some((exact) => path === exact || path.startsWith(`${exact}/`))) return true
  return LOCAL_ONLY_PREFIXES.some((prefix) => path === prefix || path.startsWith(prefix))
}
