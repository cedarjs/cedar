import fs from 'node:fs'
import path from 'node:path'

interface CopyDatabaseOverlayOptions {
  typescript: boolean
}

/**
 * Copies the files of a database overlay to a new app, on top of the template.
 *
 * The `.ts` files in the overlays only contain JavaScript syntax, so in
 * JavaScript apps they're renamed to `.js`. That way they replace the files
 * from the JavaScript template.
 */
export async function copyDatabaseOverlay(
  overlayDir: string,
  appDir: string,
  { typescript }: CopyDatabaseOverlayOptions,
) {
  await fs.promises.cp(overlayDir, appDir, { recursive: true, force: true })

  if (typescript) {
    return
  }

  for (const file of fs.globSync('**/*.ts', { cwd: overlayDir })) {
    await fs.promises.rename(
      path.join(appDir, file),
      path.join(appDir, file.replace(/\.ts$/, '.js')),
    )
  }
}
