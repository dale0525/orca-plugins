// TEST-ONLY child process: imports the real worker-routes-file module and performs one atomic save,
// printing its JSON result. The fs instrumenter is installed by `node --require` in the parent.
import { pathToFileURL } from 'node:url'

const [, , moduleSrc, targetPath, expected, docJson] = process.argv
const mod = await import(pathToFileURL(moduleSrc).href)
const document = JSON.parse(docJson)
let result
try {
  result = await mod.saveWorkerRoutesAtomic({ path: targetPath, document, expectedRevision: expected })
} catch (error) {
  result = { thrown: String((error && error.message) || error) }
}
process.stdout.write(JSON.stringify(result))
process.exit(0)
