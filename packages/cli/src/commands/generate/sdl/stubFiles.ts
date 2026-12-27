import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { Listr } from 'listr2'

import { getPaths } from '@cedarjs/project-config'

import { writeFile } from '../../../lib/index.js'
import { getSchema } from '../../../lib/schemaHelpers.js'
import { redactedModelFields } from '../helpers.js'

const STUB_HASH_MARKER = '@cedar-generator-stub-hash'
const STUB_HASH_MARKER_REGEX = new RegExp(
  `^// ${STUB_HASH_MARKER} ([0-9a-f]+)$`,
  'm',
)

function stubHash(contents: string) {
  return crypto.createHash('sha256').update(contents).digest('hex').slice(0, 16)
}

/**
 * Prepends a header to a generated stub file explaining why it exists and how
 * to replace it. The header ends with a hash of the stub's contents, so that
 * we can later tell whether the user has edited the file (see `isPristineStub`)
 */
export function addStubHeader({
  content,
  stubModel,
  generatedFor,
}: {
  content: string
  stubModel: string
  generatedFor: string
}) {
  const body = '\n\n' + content
  const marker = `// ${STUB_HASH_MARKER} PLACEHOLDER`
  const header = [
    `// Generated as a read-only stub by \`cedar generate sdl ` +
      `${generatedFor}\`,`,
    `// because ${generatedFor} has a relation to ${stubModel}, which had ` +
      `no SDL yet.`,
    `// Run \`cedar generate sdl ${stubModel}\` to replace this stub with ` +
      `the real thing.`,
    `// If you edit this file, the hash below will stop matching and you'll`,
    `// need to pass \`--force\` to overwrite it.`,
    marker,
  ].join('\n')

  const contentToHash = header + body
  const hash = stubHash(contentToHash)
  const finalMarker = `// ${STUB_HASH_MARKER} ${hash}`

  return (header + body).replace(marker, finalMarker)
}

/**
 * Returns true if `contents` is a generated stub that hasn't been edited
 * since it was generated
 */
export function isPristineStub(contents: string) {
  const match = STUB_HASH_MARKER_REGEX.exec(contents)

  if (!match) {
    return false
  }

  const contentToHash = contents.replace(
    match[0],
    `// ${STUB_HASH_MARKER} PLACEHOLDER`,
  )

  return stubHash(contentToHash) === match[1]
}

function readExistingSdlFiles(): string[] {
  const graphqlDir = getPaths().api.graphql

  if (!fs.existsSync(graphqlDir)) {
    return []
  }

  const contents: string[] = []
  const dirsToWalk = [graphqlDir]

  while (dirsToWalk.length > 0) {
    const dir = dirsToWalk.shift()

    if (!dir) {
      break
    }

    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const entryPath = path.join(dir, entry.name)

      if (entry.isDirectory()) {
        dirsToWalk.push(entryPath)
      } else if (/\.sdl\.(js|ts)$/.test(entry.name)) {
        contents.push(fs.readFileSync(entryPath, 'utf-8'))
      }
    }
  }

  return contents
}

/**
 * Returns the names of all models that `modelName` is related to, directly or
 * transitively, whose GraphQL types aren't defined in any existing SDL file.
 * Handles circular relations (e.g. Message ↔ User)
 */
export async function missingRelatedModels(
  modelName: string,
): Promise<string[]> {
  const existingSdls = readExistingSdlFiles()
  const isDefined = (typeName: string) =>
    existingSdls.some((sdl) =>
      new RegExp(`\\btype\\s+${typeName}\\b`).test(sdl),
    )

  const seen = new Set([modelName])
  const missing: string[] = []
  const queue = [modelName]

  while (queue.length > 0) {
    const current = queue.shift()

    if (!current) {
      break
    }

    const model = await getSchema(current)

    if (!model || !('fields' in model)) {
      continue
    }

    const redactedFields = redactedModelFields(model.fields)

    for (const field of model.fields) {
      // Redacted fields aren't in the generated SDL, so it doesn't need a type
      // for them. Only fields with a `relationName` are actual relations to other
      // models (`kind === 'object'` alone would also match Prisma composite
      // types, which aren't models)
      if (
        !field.relationName ||
        redactedFields.includes(field.name) ||
        seen.has(field.type)
      ) {
        continue
      }

      seen.add(field.type)
      queue.push(field.type)

      if (!isDefined(field.type)) {
        missing.push(field.type)
      }
    }
  }

  return missing
}

/**
 * Like `writeFilesTask`, but existing files that are pristine generated stubs
 * (see `isPristineStub`) are overwritten without requiring `--force`
 */
export function writeFilesWithStubsTask(
  files: Record<string, string>,
  { overwriteExisting = false }: { overwriteExisting?: boolean } = {},
) {
  const { base } = getPaths()

  return new Listr(
    Object.entries(files).map(([file, contents]) => ({
      title: `...waiting to write file \`./${path.relative(base, file)}\`...`,
      task: (_ctx: unknown, task: { title?: string }) => {
        let canOverwrite = overwriteExisting

        if (!canOverwrite && fs.existsSync(file)) {
          const existingContents = fs.readFileSync(file, 'utf-8')

          if (isPristineStub(existingContents)) {
            canOverwrite = true
          } else if (STUB_HASH_MARKER_REGEX.test(existingContents)) {
            throw new Error(
              `${file} started out as a generated stub, but has since been ` +
                'edited. Use `--force` to overwrite it.',
            )
          }
        }

        return writeFile(
          file,
          contents,
          { overwriteExisting: canOverwrite },
          task,
        )
      },
    })),
  )
}
