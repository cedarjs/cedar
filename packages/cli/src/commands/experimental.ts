import { terminalLink } from 'termi-link'
import type { Argv } from 'yargs'

import { detectCedarVersion } from '../middleware/detectProjectCedarVersion.js'

import * as experimentalLiveQueries from './experimental/live-queries/liveQueries.js'
import * as experimentalInngest from './experimental/setupInngest.js'
import * as experimentalOpenTelemetry from './experimental/setupOpentelemetry.js'
import * as experimentalReactCompiler from './experimental/setupReactCompiler.js'
import * as experimentalRsc from './experimental/setupRsc.js'
import * as experimentalStreamingSsr from './experimental/setupStreamingSsr.js'

export const command = 'experimental <command>'
export const aliases = ['exp']
export const description = 'Run or setup experimental features'

export const builder = (yargs: Argv) =>
  yargs
    .command(experimentalInngest)
    .command(experimentalLiveQueries)
    .command(experimentalOpenTelemetry)
    .command(experimentalReactCompiler)
    .command(experimentalRsc)
    .command(experimentalStreamingSsr)
    .demandCommand()
    // @ts-expect-error - Yargs TS types aren't very good
    .middleware(detectCedarVersion)
    .epilogue(
      `Also see the ${terminalLink(
        'CedarJS CLI Reference',
        'https://cedarjs.com/docs/cli-commands#experimental',
      )}`,
    )

// The yargs types require every command module to export a handler. The
// subcommands registered in `builder` do the work, so this handler does
// nothing.
export const handler = () => {}
