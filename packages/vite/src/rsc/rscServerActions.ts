import path from 'node:path'

import { getPaths } from '@cedarjs/project-config'

import { getServerActionFilesFromDist } from '../lib/entries.js'
import { StatusError } from '../lib/StatusError.js'
import { makeFilePath } from '../utils.js'

type ServerAction = (...args: unknown[]) => unknown

const SERVER_REFERENCE_TAG = Symbol.for('react.server.reference')

/**
 * Looks up the server action that `rsaId` refers to.
 *
 * `rsaId` comes straight from the request, so it's untrusted. It has the format
 * `<module path>#<export name>`, and is only ever compared to known values. A
 * module is imported only if it's one of the app's own server action modules,
 * and a function is returned only if it was registered as a server action under
 * exactly this id. The second check matters because a module with function
 * scoped "use server" directives also exports functions that aren't actions.
 *
 * @throws {StatusError} 404 for everything that isn't a known server action.
 * The message is the same in all cases, to not reveal what files exist.
 */
export async function resolveServerAction(
  rsaId: string,
): Promise<ServerAction> {
  const separatorIndex = rsaId.lastIndexOf('#')

  if (separatorIndex === -1) {
    throw createNotFoundError()
  }

  const modulePath = rsaId.slice(0, separatorIndex)
  const exportName = rsaId.slice(separatorIndex + 1)

  const actionModule = await importServerActionModule(modulePath)

  if (!actionModule || !Object.hasOwn(actionModule, exportName)) {
    throw createNotFoundError()
  }

  const action = actionModule[exportName]

  if (!isServerActionWithId(action, rsaId)) {
    throw createNotFoundError()
  }

  return action
}

async function importServerActionModule(
  modulePath: string,
): Promise<Record<string, unknown> | undefined> {
  if (globalThis.__cedarjs__vite_rsc_runtime) {
    // Populated by rscTransformUseServerPlugin
    if (!globalThis.__cedarjs__server_references?.has(modulePath)) {
      return undefined
    }

    return globalThis.__cedarjs__vite_rsc_runtime.import(modulePath)
  }

  const distRsc = getPaths().web.distRsc
  const serverActionFiles = await getServerActionFilesFromDist()
  const serverActionFile = serverActionFiles
    .map((fileName) => path.join(distRsc, fileName))
    .find((filePath) => toForwardSlashes(filePath) === modulePath)

  if (!serverActionFile) {
    return undefined
  }

  return import(makeFilePath(serverActionFile))
}

/** The ids rscTransformUseServerPlugin generates always use forward slashes */
function toForwardSlashes(filePath: string) {
  return process.platform === 'win32'
    ? filePath.replaceAll('\\', '/')
    : filePath
}

function isServerActionWithId(
  value: unknown,
  rsaId: string,
): value is ServerAction {
  return (
    typeof value === 'function' &&
    '$$typeof' in value &&
    value.$$typeof === SERVER_REFERENCE_TAG &&
    '$$id' in value &&
    value.$$id === rsaId
  )
}

function createNotFoundError() {
  return new StatusError('Server action not found', 404)
}
