// Has the same name as the helper Cedar's generated Universal Deploy module
// imports, so the build shows the two don't clash
function catchHandlerErrors(message: string) {
  return new Error(message)
}

export async function handleRequest(_request: Request): Promise<Response> {
  throw catchHandlerErrors('boom from the fixture')
}
