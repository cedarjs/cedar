import { terminalLink } from 'termi-link'
import type { Argv } from 'yargs'

import * as destroyCell from './destroy/cell/cell.js'
import * as destroyComponent from './destroy/component/component.js'
import * as destroyDirective from './destroy/directive/directive.js'
import * as destroyFunction from './destroy/function/function.js'
import * as destroyLayout from './destroy/layout/layout.js'
import * as destroyPage from './destroy/page/page.js'
import * as destroyScaffold from './destroy/scaffold/scaffold.js'
import * as destroySdl from './destroy/sdl/sdl.js'
import * as destroyService from './destroy/service/service.js'

export const command = 'destroy <type>'
export const aliases = ['d']
export const description = 'Rollback changes made by the generate command'

export const builder = (yargs: Argv) =>
  yargs
    .command(destroyCell)
    .command(destroyComponent)
    .command(destroyDirective)
    .command(destroyFunction)
    .command(destroyLayout)
    .command(destroyPage)
    .command(destroyScaffold)
    .command(destroySdl)
    .command(destroyService)
    .demandCommand()
    .epilogue(
      `Also see the ${terminalLink(
        'CedarJS CLI Reference',
        'https://cedarjs.com/docs/cli-commands#destroy-alias-d',
      )}`,
    )

// The yargs types require every command module to export a handler. The
// subcommands registered in `builder` do the work, so this handler does
// nothing.
export const handler = () => {}
