import fs from 'node:fs'
import path from 'node:path'

import untildify from 'untildify'

import { createClaimableNeonDatabase } from '@cedarjs/cli-helpers/neon'
import { ReactiveTUIContent, RedwoodStyling } from '@cedarjs/tui'

import { copyDatabaseOverlay } from './database-overlay.ts'
import { handleNewDirectoryNamePreference } from './handle-args.js'
import type { PackageManager } from './handle-args.js'
import { getDlx } from './package-manager.js'
import { replacePlaceholders } from './placeholders.ts'
import { UID, shutdownTelemetry, recordErrorViaTelemetry } from './telemetry.js'
import { tui } from './tui.js'

interface CreateProjectFilesOptions {
  templateDir: string
  templatesDir: string
  overwrite: boolean
  packageManager: PackageManager
  database: string
  typescript: boolean
}

export async function createProjectFiles(
  appDir: string,
  {
    templateDir,
    templatesDir,
    overwrite,
    packageManager,
    database,
    typescript,
  }: CreateProjectFilesOptions,
) {
  let newAppDir = appDir
  const overlayDir = path.join(templatesDir, 'overlays', packageManager)

  const tuiContent = new ReactiveTUIContent({
    mode: 'text',
    content: 'Creating project files',
    spinner: {
      enabled: true,
    },
  })
  tui.startReactive(tuiContent)

  newAppDir = await doesDirectoryAlreadyExist(newAppDir, { overwrite })

  // Ensure the new app directory exists
  fs.mkdirSync(path.dirname(newAppDir), { recursive: true })

  // Copy the template files to the new app directory
  // Have to use fs.promises.cp here because of a bug in yarn
  // See https://github.com/yarnpkg/berry/issues/6488
  await fs.promises.cp(templateDir, newAppDir, {
    recursive: true,
    force: true,
  })
  await fs.promises.cp(overlayDir, newAppDir, { recursive: true, force: true })

  let databaseUrl = ''
  let directDatabaseUrl = ''
  let neonClaimExpiry = ''
  let neonClaimCommand = ''

  // Apply database overlay if pglite is selected
  if (database === 'pglite') {
    // Remove the template's prisma config since the overlay provides its own
    const templatePrismaConfig = path.join(
      newAppDir,
      'api',
      'prisma.config.cjs',
    )

    try {
      await fs.promises.unlink(templatePrismaConfig)
    } catch {
      // Ignore if the file doesn't exist
    }

    const dbOverlayDir = path.join(
      templatesDir,
      '..',
      'database-overlays',
      'pglite',
    )
    await copyDatabaseOverlay(dbOverlayDir, newAppDir, { typescript })
  } else if (database === 'neon-postgres') {
    const dbOverlayDir = path.join(
      templatesDir,
      '..',
      'database-overlays',
      'neon-postgres',
    )
    await copyDatabaseOverlay(dbOverlayDir, newAppDir, { typescript })

    const neonClaim = `${getDlx(packageManager)} neon@latest claim`

    try {
      const database = await createClaimableNeonDatabase()

      databaseUrl = database.databaseUrl
      directDatabaseUrl = database.directDatabaseUrl
      neonClaimExpiry = database.expiresAt.toUTCString()
      neonClaimCommand = `${neonClaim} accept ${database.projectId}`

      tui.drawText('  Database created successfully')
      tui.drawText(`  It expires on ${neonClaimExpiry}`)
      tui.drawText("  To keep it, run this command in your app's directory:")
      tui.drawText('    ' + neonClaimCommand)
      tui.drawText(
        '  Claiming the database changes its password. Afterwards, copy the new',
      )
      tui.drawText(
        '  connection strings from the Neon Console to .env: the one with',
      )
      tui.drawText(
        '  connection pooling to DATABASE_URL, and the one without it to',
      )
      tui.drawText('  DIRECT_DATABASE_URL')
      tui.drawText('')
    } catch (e) {
      // These values make the comment in the generated `.env` correct for a
      // database that's created manually in the app's directory
      neonClaimExpiry = '72 hours after it was created'
      neonClaimCommand = `${neonClaim} accept`

      const errorMessage = e instanceof Error ? e.message : String(e)
      tui.displayWarning(
        'Could not create database',
        `Run \`${neonClaim} create --file .env\` in your app's directory to ` +
          'manually create one. Then copy the value of DATABASE_URL_UNPOOLED ' +
          `to DIRECT_DATABASE_URL in .env.\n\n${errorMessage}`,
      )
    }
  }

  // .gitignore is renamed here to force file inclusion during publishing
  fs.renameSync(
    path.join(newAppDir, 'gitignore.template'),
    path.join(newAppDir, '.gitignore'),
  )

  // `yarn pack` never includes a `.yarnrc.yml`, so the yarn overlay ships it
  // as `yarnrc.yml.template`
  const yarnrcTemplatePath = path.join(newAppDir, 'yarnrc.yml.template')

  if (fs.existsSync(yarnrcTemplatePath)) {
    fs.renameSync(yarnrcTemplatePath, path.join(newAppDir, '.yarnrc.yml'))
  }

  await replacePlaceholders(newAppDir, {
    packageManager,
    databaseUrl,
    directDatabaseUrl,
    neonClaimExpiry,
    neonClaimCommand,
  })

  // Write the uid
  fs.mkdirSync(path.join(newAppDir, '.cedar'), { recursive: true })
  fs.writeFileSync(path.join(newAppDir, '.cedar', 'telemetry.txt'), UID)

  const filesCreated = `${RedwoodStyling.green('✔')} Project files created`
  tuiContent.update({ spinner: { enabled: false }, content: filesCreated })
  tui.stopReactive()

  return newAppDir
}

async function doesDirectoryAlreadyExist(
  appDir: string,
  {
    overwrite,
    suppressWarning,
  }: { overwrite: boolean; suppressWarning?: boolean },
) {
  let newAppDir = appDir

  // Check if the new app directory already exists
  if (fs.existsSync(newAppDir) && !overwrite) {
    // Check if the directory contains files and show an error if it does
    if (fs.readdirSync(newAppDir).length > 0) {
      const styledAppDir = RedwoodStyling.info(newAppDir)

      if (!suppressWarning) {
        tui.stopReactive(true)
        tui.displayWarning(
          'Project directory already contains files',
          [`'${styledAppDir}' already exists and is not empty`].join('\n'),
        )
      }

      try {
        const response = await tui.prompt<{
          projectDirectoryAlreadyExists: string
        }>({
          type: 'select',
          name: 'projectDirectoryAlreadyExists',
          message: 'How would you like to proceed?',
          choices: [
            'Quit install',
            `Overwrite files in '${styledAppDir}' and continue install`,
            'Specify a different directory',
          ],
          initial: 0,
        })

        if (responseIsOverwrite(response, styledAppDir)) {
          // "Overwrite" falls through intentionally. force:true on cp handles
          // the merge
        } else if (responseIsDifferentDir(response)) {
          // specify a different directory

          const newDirectoryName = await handleNewDirectoryNamePreference()

          if (/^~\w/.test(newDirectoryName)) {
            tui.stopReactive(true)
            tui.displayError(
              'The `~username` syntax is not supported here',
              'Please use the full path or specify the target directory on the command line.',
            )

            // Calling doesDirectoryAlreadyExist again with the same old
            // appDir as a way to prompt the user for a new directory name
            // after displaying the error above
            newAppDir = await doesDirectoryAlreadyExist(appDir, {
              overwrite,
              suppressWarning: true,
            })
          } else {
            newAppDir = path.resolve(process.cwd(), untildify(newDirectoryName))
          }

          // check to see if the new directory exists
          newAppDir = await doesDirectoryAlreadyExist(newAppDir, { overwrite })
        } else if (responseIsQuit(response)) {
          // quit and throw an error
          recordErrorViaTelemetry(
            'User quit after directory already exists error',
          )
          await shutdownTelemetry()
          process.exit(1)
        }
      } catch {
        recordErrorViaTelemetry(
          `User cancelled install after directory already exists error`,
        )
        await shutdownTelemetry()
        process.exit(1)
      }
    }
  }

  return newAppDir
}

function responseIsOverwrite(
  response: { projectDirectoryAlreadyExists: string },
  styledAppDir: string,
): boolean {
  return (
    response.projectDirectoryAlreadyExists ===
    `Overwrite files in '${styledAppDir}' and continue install`
  )
}

function responseIsDifferentDir(response: {
  projectDirectoryAlreadyExists: string
}): boolean {
  return (
    response.projectDirectoryAlreadyExists === 'Specify a different directory'
  )
}

function responseIsQuit(response: {
  projectDirectoryAlreadyExists: string
}): boolean {
  return response.projectDirectoryAlreadyExists === 'Quit install'
}
