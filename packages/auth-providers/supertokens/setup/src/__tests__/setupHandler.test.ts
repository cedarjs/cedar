// mock Telemetry for CLI commands so they don't try to spawn a process
vi.mock('@cedarjs/telemetry', () => {
  return {
    errorTelemetry: () => vi.fn(),
    timedTelemetry: () => vi.fn(),
  }
})

vi.mock('@cedarjs/cli-helpers/paths', () => {
  return {
    getPaths: () => {
      return {
        web: {
          src: '',
          app: '',
          routes: 'Routes.tsx',
        },
        base: '',
      }
    },
  }
})

vi.mock('@cedarjs/cli-helpers/auth/setupHelpers', () => {
  return {
    standardAuthHandler: vi.fn(),
  }
})

vi.mock('node:fs', async () => ({ default: (await import('memfs')).fs }))

import fs from 'node:fs'
import path from 'node:path'

import { vol } from 'memfs'
import { vi, beforeEach, describe, it, expect } from 'vitest'

import { standardAuthHandler } from '@cedarjs/cli-helpers/auth/setupHelpers'

import { addRoutingLogic, handler } from '../setupHandler'

describe('addRoutingLogic', () => {
  it('modifies the Routes.{jsx,tsx} file', () => {
    vol.fromJSON({
      'Routes.tsx':
        "// In this file, all Page components from 'src/pages' are auto-imported." +
        `
import { Router, Route } from '@cedarjs/router'

import { useAuth } from './auth.js'

const Routes = () => {
  return (
    <Router useAuth={useAuth}>
      <Route path="/login" page={LoginPage} name="login" />
      <Route path="/signup" page={SignupPage} name="signup" />
      <Route notfound page={NotFoundPage} />
    </Router>
  )
}

export default Routes
`,
    })

    addRoutingLogic.task()

    expect(fs.readFileSync('Routes.tsx', 'utf-8')).toMatchInlineSnapshot(`
      "// In this file, all Page components from 'src/pages' are auto-imported.
      import { canHandleRoute, getRoutingComponent } from 'supertokens-auth-react/ui'

      import { Router, Route } from '@cedarjs/router'

      import { useAuth, PreBuiltUI } from './auth.js'

      const Routes = () => {
        if (canHandleRoute(PreBuiltUI)) {
          return getRoutingComponent(PreBuiltUI)
        }
        return (
          <Router useAuth={useAuth}>
            <Route path="/login" page={LoginPage} name="login" />
            <Route path="/signup" page={SignupPage} name="signup" />
            <Route notfound page={NotFoundPage} />
          </Router>
        )
      }

      export default Routes
      "
    `)
  })

  it('handles a Routes.{jsx,tsx} file with a legacy setup', () => {
    vol.fromJSON({
      'Routes.tsx':
        "// In this file, all Page components from 'src/pages' are auto-imported." +
        `
import SuperTokens from 'supertokens-auth-react'

import { Router, Route } from '@cedarjs/router'

import { useAuth } from './auth'

const Routes = () => {
  if (SuperTokens.canHandleRoute()) {
    return SuperTokens.getRoutingComponent()
  }

  return (
    <Router useAuth={useAuth}>
      <Route path="/login" page={LoginPage} name="login" />
      <Route path="/signup" page={SignupPage} name="signup" />
      <Route notfound page={NotFoundPage} />
    </Router>
  )
}

export default Routes
`,
    })

    addRoutingLogic.task()

    expect(fs.readFileSync('Routes.tsx', 'utf-8')).toMatchInlineSnapshot(`
      "// In this file, all Page components from 'src/pages' are auto-imported.

      import { canHandleRoute, getRoutingComponent } from 'supertokens-auth-react/ui'

      import { Router, Route } from '@cedarjs/router'

      import { useAuth, PreBuiltUI } from './auth'

      const Routes = () => {
        if (canHandleRoute(PreBuiltUI)) {
          return getRoutingComponent(PreBuiltUI)
        }

        return (
          <Router useAuth={useAuth}>
            <Route path="/login" page={LoginPage} name="login" />
            <Route path="/signup" page={SignupPage} name="signup" />
            <Route notfound page={NotFoundPage} />
          </Router>
        )
      }

      export default Routes
      "
    `)
  })
})

describe('supertokens setup handler', () => {
  beforeEach(() => {
    vi.mocked(standardAuthHandler).mockClear()
    vol.fromJSON({
      [path.resolve(__dirname, '../../package.json')]: '{ "version": "0.0.0" }',
    })
  })

  it.each([true, false, undefined])(
    'passes verbose: %s to standardAuthHandler',
    async (verbose) => {
      await handler({ force: false, verbose })

      expect(standardAuthHandler).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ provider: 'supertokens', verbose }),
      )
    },
  )
})
