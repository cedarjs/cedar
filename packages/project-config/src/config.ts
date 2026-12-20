import fs from 'node:fs'

import merge from 'deepmerge'
import * as toml from 'smol-toml'
import { env as envInterpolation } from 'string-env-interpolation'

import { getConfigPath } from './configPath.js'

export enum TargetEnum {
  NODE = 'node',
  BROWSER = 'browser',
  REACT_NATIVE = 'react-native',
  ELECTRON = 'electron',
}

export interface NodeTargetConfig {
  title: string
  name?: string
  host?: string
  port: number
  path: string
  target: TargetEnum.NODE
  prismaConfig: string
  prismaGenerateArgs: string[]
  serverConfig: string
  debugPort?: number | boolean
}

interface BrowserTargetConfig {
  title: string
  name?: string
  host?: string
  port: number
  path: string
  target: TargetEnum.BROWSER
  includeEnvironmentVariables: string[]
  /**
   * Specify the URL to your api-server.
   * This can be an absolute path proxied on the current domain (`/.netlify/functions`),
   * or a fully qualified URL (`https://api.example.org:8911/functions`).
   *
   * Note: This should not include the path to the GraphQL Server.
   **/
  apiUrl: string
  /**
   * Optional: FQDN or absolute path to the GraphQL serverless function, without the trailing slash.
   * This will override the apiUrl configuration just for the graphql function
   * Example: `./redwood/functions/graphql` or `https://api.redwoodjs.com/graphql`
   */
  apiGraphQLUrl?: string
  /**
   * Optional: The public URL of the app, like `https://example.com`. It's used
   * to turn relative URLs into absolute ones where an absolute URL is
   * required, for example in the Open Graph tags `<Metadata>` renders.
   */
  siteUrl?: string

  fastRefresh: boolean
  a11y: boolean
  sourceMap: boolean
}

interface GraphiQLStudioConfig {
  endpoint?: string
  authImpersonation?: AuthImpersonationConfig
}

type SupportedAuthImpersonationProviders = 'dbAuth' | 'netlify' | 'supabase'

interface AuthImpersonationConfig {
  authProvider?: SupportedAuthImpersonationProviders
  jwtSecret?: string
  userId?: string
  email?: string
  roles?: string[]
}

/**
 * The GraphQL scalars that the web side parses into a richer type than the
 * string they arrive as, and the type to parse each one into. A scalar that is
 * not listed stays a string.
 */
export interface ParsedScalarsConfig {
  /**
   * Parses `DateTime` values into `Date` objects.
   */
  DateTime?: 'Date'
}

interface StudioConfig {
  basePort: number
  graphiql?: GraphiQLStudioConfig
}

export interface Config {
  web: BrowserTargetConfig
  api: NodeTargetConfig
  browser: {
    open: boolean | string
  }
  generate: {
    tests: boolean
    stories: boolean
    nestScaffoldByModel: boolean
  }
  graphql: {
    fragments: boolean
    trustedDocuments: boolean
    includeScalars: {
      File: boolean
    }
    parsedScalars: ParsedScalarsConfig
  }
  notifications: {
    versionUpdates: string[]
  }
  studio: StudioConfig
  test: {
    /**
     * When true, `cedar test api` automatically supplies Prisma's
     * `PRISMA_USER_CONSENT_FOR_DANGEROUS_AI_ACTION` env var for the
     * destructive test-database reset, instead of requiring a human to set
     * it, whenever the reset target has already passed Cedar's own
     * test-database identity guard (a check that the resolved test database
     * isn't the same database as `DATABASE_URL`). Opt-in and off by
     * default: this only shortcuts Prisma's AI-agent consent prompt, not
     * Cedar's guard against resetting the wrong database.
     */
    autoConsentToDbReset: boolean
  }
  experimental: {
    opentelemetry: {
      enabled: boolean
      wrapApi: boolean
      apiSdk?: string
    }
    cli: {
      autoInstall: boolean
      plugins: CLIPlugin[]
    }
    useSDLCodeGenForGraphQLTypes: boolean
    streamingSsr: {
      enabled: boolean
    }
    rsc: {
      enabled: boolean
    }
    realtime: {
      enabled: boolean
    }
    reactCompiler: {
      enabled: boolean
      lintOnly: boolean
    }
    packagesWorkspace: PackagesWorkspaceConfig
    gqlorm: {
      enabled: boolean
      organizationModel?: string
      membershipModel?: string
      membershipUserField?: string
      membershipOrganizationField?: string
    }
  }
}

export interface CLIPlugin {
  package: string
  enabled?: boolean
}

export interface PackageWorkspaceOptions {
  /**
   * Suppress `cedar dev`'s "missing watch script" warning for this package.
   * Useful for packages that are intentionally watch-less, e.g. a
   * script/CLI package run directly with `node` and no build step.
   */
  skipWatchWarning?: boolean
}

/**
 * Config for the experimental `cedar g package` workspace feature. Besides
 * the `enabled` gate, this can hold a named sub-table per package, keyed by
 * package name, which also defines per-package `cedar dev` behavior (e.g.
 * `skipWatchWarning`), e.g.:
 *
 * ```toml
 * [experimental.packagesWorkspace.pipeline]
 *   skipWatchWarning = true
 * ```
 */
export interface PackagesWorkspaceConfig {
  enabled: boolean
  [packageName: string]: boolean | PackageWorkspaceOptions | undefined
}

export const DEFAULT_CONFIG: Config = {
  web: {
    title: 'Cedar App',
    port: 8910,
    path: './web',
    target: TargetEnum.BROWSER,
    includeEnvironmentVariables: [],
    apiUrl: '/.api/functions',
    fastRefresh: true,
    a11y: true,
    sourceMap: false,
  },
  api: {
    title: 'Cedar App',
    port: 8911,
    path: './api',
    target: TargetEnum.NODE,
    prismaConfig: './api/prisma.config.cjs',
    prismaGenerateArgs: [],
    serverConfig: './api/server.config.js',
    debugPort: undefined,
  },
  graphql: {
    fragments: false,
    trustedDocuments: false,
    includeScalars: { File: true },
    parsedScalars: {},
  },
  browser: {
    open: false,
  },
  generate: {
    tests: true,
    stories: true,
    nestScaffoldByModel: true,
  },
  notifications: {
    versionUpdates: [],
  },
  studio: {
    basePort: 4318,
    graphiql: {
      authImpersonation: {
        authProvider: undefined,
        userId: undefined,
        email: undefined,
        jwtSecret: 'secret',
      },
    },
  },
  test: {
    autoConsentToDbReset: false,
  },
  experimental: {
    opentelemetry: {
      enabled: false,
      wrapApi: true,
    },
    cli: {
      autoInstall: true,
      plugins: [
        {
          package: '@cedarjs/cli-storybook-vite',
        },
        {
          package: '@cedarjs/cli-data-migrate',
        },
      ],
    },
    useSDLCodeGenForGraphQLTypes: false,
    streamingSsr: {
      enabled: false,
    },
    rsc: {
      enabled: false,
    },
    realtime: {
      enabled: false,
    },
    reactCompiler: {
      enabled: false,
      lintOnly: false,
    },
    packagesWorkspace: {
      enabled: false,
    },
    gqlorm: {
      enabled: false,
      organizationModel: 'Organization',
      membershipModel: 'Membership',
      membershipUserField: 'userId',
      membershipOrganizationField: 'organizationId',
    },
  },
}

/**
 * These configuration options are modified by the user via the Cedar config
 * file.
 *
 * @param configPath Path to the config file. Defaults to automatically finding
 *   the project config file (cedar.toml or redwood.toml)
 */
export function getConfig(configPath?: string): Config {
  const config = merge(DEFAULT_CONFIG, getRawConfig(configPath))
  return config
}

/**
 * The value each parsed scalar can be set to in `cedar.toml`
 */
const SUPPORTED_PARSED_SCALARS: Record<string, readonly string[]> = {
  DateTime: ['Date'],
}

/**
 * Returns the `graphql.parsedScalars` setting from `cedar.toml`, checked
 * against the values Cedar supports. A scalar that is not in the returned
 * object is not parsed and stays a string.
 *
 * @param config The project config. Defaults to the config of the current
 *   project
 * @throws When the setting names a scalar that can't be parsed, or a value
 *   the scalar can't be parsed into
 */
export function getParsedScalars(
  config: Config = getConfig(),
): ParsedScalarsConfig {
  // `cedar.toml` is not type checked, so any value can show up here, and
  // `Object.entries` silently returns no entries for a non-object like
  // `false` instead of a type error
  const parsedScalars: unknown = config.graphql.parsedScalars

  if (
    typeof parsedScalars !== 'object' ||
    parsedScalars === null ||
    Array.isArray(parsedScalars)
  ) {
    throw new Error(
      `graphql.parsedScalars in cedar.toml must be a table, for example ` +
        `[graphql.parsedScalars]\n  DateTime = "Date", not ` +
        `${JSON.stringify(parsedScalars)}.`,
    )
  }

  const entries: [string, unknown][] = Object.entries(parsedScalars)

  for (const [scalar, value] of entries) {
    const supportedValues = SUPPORTED_PARSED_SCALARS[scalar]

    if (!supportedValues) {
      throw new Error(
        `"${scalar}" can't be set in graphql.parsedScalars in cedar.toml. ` +
          'Only ' +
          Object.keys(SUPPORTED_PARSED_SCALARS).join(', ') +
          ' can be parsed. Remove it to keep the scalar as a string.',
      )
    }

    if (typeof value !== 'string' || !supportedValues.includes(value)) {
      throw new Error(
        `${JSON.stringify(value)} is not a supported value for ` +
          `graphql.parsedScalars.${scalar} in cedar.toml. Use ` +
          supportedValues.map((v) => JSON.stringify(v)).join(' or ') +
          ', or remove it to keep the scalar as a string.',
      )
    }
  }

  return config.graphql.parsedScalars
}

/**
 * Returns a JSON representation of the config file without any default values.
 *
 * @param configPath Path to the config file. Defaults to automatically finding
 *   the project config file (cedar.toml or redwood.toml)
 */
export function getRawConfig(configPath = getConfigPath()) {
  try {
    return toml.parse(envInterpolation(fs.readFileSync(configPath, 'utf8')))
  } catch (e) {
    throw new Error(`Could not parse "${configPath}": ${e}`)
  }
}
