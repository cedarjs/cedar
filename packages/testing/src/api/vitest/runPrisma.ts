import execa from 'execa'

import { getPaths } from '@cedarjs/project-config'
import {
  findLocalBin,
  getPackageManager,
} from '@cedarjs/project-config/packageManager'

/**
 * Runs a Prisma command through the Cedar CLI. A command that fails doesn't
 * throw, check `failed` on the result.
 */
export function runPrisma(prismaArgs: string[], env: NodeJS.ProcessEnv) {
  const apiBase = getPaths().api.base
  const command = ['prisma', ...prismaArgs]

  const pm = getPackageManager()
  // This kind of logic should not live here. We have it in cli-helpers, but
  // it also doesn't make sense to have the testing package depend on
  // cli-helpers I don't think. So I duplicate the logic here.
  // see `runTransitiveBinSync` in packages/cli-helpers/src/packageManager/exec.ts
  const localCedarBin =
    pm === 'pnpm' ? undefined : findLocalBin('cedar', apiBase)
  const [file, args] = localCedarBin
    ? [localCedarBin, command]
    : [pm === 'pnpm' ? pm : 'npx', ['cedar', ...command]]

  // Output is captured rather than inherited so that, on failure, it can be
  // included in the thrown error's message, which is what Vitest reports.
  return execa(file, args, { cwd: apiBase, env, reject: false })
}

export function joinOutput(
  stdout: string | undefined,
  stderr: string | undefined,
) {
  return [stdout, stderr]
    .map((stream) => stream?.trim())
    .filter((stream): stream is string => Boolean(stream))
    .join('\n')
}
