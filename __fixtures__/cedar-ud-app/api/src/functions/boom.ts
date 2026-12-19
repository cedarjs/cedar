// These have the same names as the bindings Cedar's generated Universal Deploy
// module adds next to this file's code (without their `__cedar_` prefix), so
// the build shows the two don't clash
function catchHandlerErrors(message: string) {
  return new Error(message)
}

function buildCedarContext() {
  return 'boom from the fixture'
}

function createFunctionFetch() {
  return catchHandlerErrors(buildCedarContext())
}

export async function handleRequest(_request: Request): Promise<Response> {
  throw createFunctionFetch()
}
