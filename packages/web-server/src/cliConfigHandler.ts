import type { ParsedOptions } from './types.js'
import { serveWeb } from './webServer.js'

export async function handler(options: ParsedOptions) {
  try {
    // Change this to a dynamic import when we add other handlers
    await serveWeb(options)
  } catch (error) {
    process.exitCode ||= 1
    const message = error instanceof Error ? error.message : String(error)
    console.error(`Error: ${message}`)
  }
}
