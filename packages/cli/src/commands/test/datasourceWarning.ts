import Enquirer from 'enquirer'

import { getPaths } from '@cedarjs/project-config'
import { getPrismaDatasourceUrlEnvVar } from '@cedarjs/project-config/prismaDatasourceUrl'

interface Args {
  force?: boolean
}

// Prompt before Vitest starts, while the process still has an interactive TTY.
// The test setup verifies the reset target even when --force skips this prompt.
export async function warnIfNonStandardDatasourceUrl({ force }: Args = {}) {
  if (force || process.env.CEDAR_SKIP_DB_PUSH === '1') {
    return
  }

  const envVarName = getPrismaDatasourceUrlEnvVar(getPaths().api.prismaConfig)
  if (
    !envVarName ||
    envVarName === 'DATABASE_URL' ||
    envVarName === 'TEST_DATABASE_URL'
  ) {
    return
  }

  console.warn(
    `Prisma reads its datasource URL from "${envVarName}". ` +
      'If a reset is needed, Cedar will set this variable to the test ' +
      'database URL only for the reset command.',
  )

  const { proceed } = await Enquirer.prompt<{ proceed: boolean }>({
    type: 'confirm',
    name: 'proceed',
    message: 'Are you sure you want to continue?',
    initial: false,
  })

  if (!proceed) {
    console.log('Aborting.')
    process.exit(1)
  }
}
