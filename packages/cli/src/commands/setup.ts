import { terminalLink } from 'termi-link'
import type { Argv } from 'yargs'

import { detectCedarVersion } from '../middleware/detectProjectCedarVersion.js'

import * as setupAuth from './setup/auth/auth.js'
import * as setupCache from './setup/cache/cache.js'
import * as setupDatabase from './setup/database/database.js'
import * as setupDeploy from './setup/deploy/deploy.js'
import * as setupDocker from './setup/docker/docker.js'
import * as setupGenerator from './setup/generator/generator.js'
import * as setupGraphql from './setup/graphql/graphql.js'
import * as setupI18n from './setup/i18n/i18n.js'
import * as setupJobs from './setup/jobs/jobs.js'
import * as setupMailer from './setup/mailer/mailer.js'
import * as setupMiddleware from './setup/middleware/middleware.js'
import * as setupMonitoring from './setup/monitoring/monitoring.js'
import * as setupNeon from './setup/neon/neon.js'
import * as setupOwnership from './setup/ownership/ownership.js'
import * as setupPackage from './setup/package/package.js'
import * as setupPermissions from './setup/permissions/permissions.js'
import * as setupRealtime from './setup/realtime/realtime.js'
import * as setupServerFile from './setup/server-file/serverFile.js'
import * as setupTenancy from './setup/tenancy/tenancy.js'
import * as setupUi from './setup/ui/ui.js'
import * as setupUploads from './setup/uploads/uploads.js'
export const command = 'setup <command>'
export const description = 'Initialize project config and install packages'

export const builder = (yargs: Argv) =>
  yargs
    .command(setupAuth)
    .command(setupCache)
    .command(setupDatabase)
    .command(setupDeploy)
    .command(setupDocker)
    .command(setupGenerator)
    // @ts-expect-error - Yargs TS types aren't very good
    .command(setupGraphql)
    .command(setupI18n)
    .command(setupJobs)
    .command(setupMailer)
    // @ts-expect-error - Yargs TS types aren't very good
    .command(setupMiddleware)
    // @ts-expect-error - Yargs TS types aren't very good
    .command(setupMonitoring)
    .command(setupNeon)
    .command(setupOwnership)
    .command(setupPackage)
    // @ts-expect-error - Yargs TS types aren't very good
    .command(setupPermissions)
    .command(setupRealtime)
    .command(setupServerFile)
    // @ts-expect-error - Yargs TS types aren't very good
    .command(setupTenancy)
    // @ts-expect-error - Yargs TS types aren't very good
    .command(setupUi)
    .command(setupUploads)
    .demandCommand()
    // @ts-expect-error - Yargs TS types aren't very good
    .middleware(detectCedarVersion)
    .epilogue(
      `Also see the ${terminalLink(
        'CedarJS CLI Reference',
        'https://cedarjs.com/docs/cli-commands#setup',
      )}`,
    )

// The yargs types require every command module to export a handler. The
// subcommands registered in `builder` do the work, so this handler does
// nothing.
export const handler = () => {}
