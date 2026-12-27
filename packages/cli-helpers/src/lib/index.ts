import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import path from 'path'

import type {
  ListrTaskWrapper,
  ListrRenderer,
  ListrGetRendererClassFromValue,
} from 'listr2'
import { Listr } from 'listr2'
import { format } from 'prettier'

import { colors } from './colors.js'
import { getPaths } from './paths.js'
import { transpileTSToJS } from './transpileTSToJS.js'

// TODO: Move this into `generateTemplate` when all templates have TS support
/*
 * Convert a generated TS template file into JS.
 */
export const transformTSToJS = (filename: string, content: string) => {
  if (!content) {
    return content
  }

  let code: string

  try {
    code = transpileTSToJS(filename, content)
  } catch (e) {
    console.error(colors.error(e instanceof Error ? e.message : String(e)))

    process.exit(1)
  }

  return prettify(filename.replace(/\.ts(x)?$/, '.js$1'), code)
}

/**
 * This returns the config present in `prettier.config.cjs` or
 * `prettier.config.mjs` of a Cedar project.
 */
export const getPrettierOptions = async () => {
  try {
    const cjsPath = path.join(getPaths().base, 'prettier.config.cjs')
    const mjsPath = path.join(getPaths().base, 'prettier.config.mjs')
    const prettierConfigPath = fs.existsSync(cjsPath) ? cjsPath : mjsPath

    const { default: options } = await import(
      pathToFileURL(prettierConfigPath).href
    )

    if (options.tailwindStylesheet?.startsWith('.')) {
      // Make this work with --cwd
      options.tailwindStylesheet = path.join(
        process.env.CEDAR_CWD ?? process.env.RWJS_CWD ?? process.cwd(),
        options.tailwindStylesheet,
      )
    }

    return options
  } catch {
    return undefined
  }
}

export const prettify = async (
  templateFilename: string,
  renderedTemplate: string,
): Promise<string> => {
  // We format .js and .css templates, we need to tell prettier which parser
  // we're using.
  // https://prettier.io/docs/en/options.html#parser
  const parser = {
    '.css': 'css',
    '.js': 'babel',
    '.cjs': 'babel',
    '.mjs': 'babel',
    '.ts': 'babel-ts',
    '.mts': 'babel-ts',
    '.tsx': 'babel-ts',
  }[path.extname(templateFilename.replace('.template', ''))]

  if (typeof parser === 'undefined') {
    return renderedTemplate
  }

  const prettierOptions = await getPrettierOptions()

  return format(renderedTemplate, {
    ...prettierOptions,
    parser,
  })
}

export type ExistingFiles = 'OVERWRITE' | 'SKIP' | 'FAIL'

export const writeFile = <
  Renderer extends typeof ListrRenderer,
  FallbackRenderer extends typeof ListrRenderer = Renderer,
>(
  target: string,
  contents: string,
  { existingFiles = 'FAIL' }: { existingFiles?: ExistingFiles } = {},
  // TODO: Remove type cast by finding all places `writeFile` is used and
  // making sure a proper task is passed in
  task: ListrTaskWrapper<
    never,
    Renderer,
    FallbackRenderer
  > = {} as ListrTaskWrapper<never, Renderer, FallbackRenderer>,
) => {
  const { base } = getPaths()
  task.title = `Writing \`./${path.relative(base, target)}\``
  const exists = fs.existsSync(target)

  if (exists && existingFiles === 'FAIL') {
    throw new Error(`${target} already exists.`)
  }

  if (exists && existingFiles === 'SKIP') {
    task.skip(`Skipping update of \`./${path.relative(base, target)}\``)
    return
  }

  const filename = path.basename(target)
  const targetDir = target.replace(filename, '')
  fs.mkdirSync(targetDir, { recursive: true })
  fs.writeFileSync(target, contents)
  task.title = `Successfully wrote file \`./${path.relative(base, target)}\``
}

/**
 * Creates a list of tasks that write files to the disk.
 *
 * @param files - {[filepath]: contents}
 */
export const writeFilesTask = <Renderer extends typeof ListrRenderer>(
  files: Record<string, string>,
  options: { existingFiles: ExistingFiles },
) => {
  const { base } = getPaths()

  return new Listr(
    Object.keys(files).map((file) => {
      const contents = files[file]

      return {
        title: `...waiting to write file \`./${path.relative(base, file)}\`...`,
        task: (
          _ctx: never,
          task: ListrTaskWrapper<
            never,
            ListrGetRendererClassFromValue<Renderer>,
            ListrGetRendererClassFromValue<Renderer>
          >,
        ) => {
          return writeFile(file, contents, options, task)
        },
      }
    }),
  )
}
