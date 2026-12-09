/**
 * Mount the Novel Workbench Host plugin's Connection Fetch routes for tests and
 * expose them as node:http-shaped `(req, res)` handlers, so route tests keep
 * exercising the real transport adapter the browser uses.
 */

function headerRecord(headers = {}) {
  const result = {}
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined || value === null) continue
    result[String(name).toLowerCase()] = String(value)
  }
  return result
}

async function requestBody(req) {
  if (!req || typeof req[Symbol.asyncIterator] !== 'function') return undefined
  const chunks = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  return chunks.length > 0 ? Buffer.concat(chunks) : undefined
}

export function mountHostRoutes(apply) {
  const definitions = new Map()
  apply({
    connection: {
      fetch: {
        register(definition) {
          definitions.set(definition.path, definition)
          return () => definitions.delete(definition.path)
        },
      },
    },
  })
  const routes = new Map()
  for (const [path, definition] of definitions) {
    routes.set(path, async (req, res) => {
      const url = 'http://novel.internal' + (req?.url || path)
      const body = await requestBody(req)
      const response = await definition.fetch(new Request(url, {
        method: req?.method || 'GET',
        headers: headerRecord(req?.headers),
        ...(body === undefined ? {} : { body }),
      }))
      const headers = {}
      response.headers.forEach((value, name) => { headers[name] = value })
      res.writeHead(response.status, headers)
      const payload = Buffer.from(await response.arrayBuffer())
      if (typeof res.write === 'function' && res.write !== res.end) {
        if (payload.length > 0) res.write(payload)
        res.end()
        return
      }
      res.end(payload)
    })
  }
  return routes
}
