import {
  getMigrationsPath,
  getSchemaPath,
  loadPrismaConfig,
} from '@cedarjs/project-config'

// Prisma loads this module in the reset process. Capture the checked URL
// before loading project code and keep credentials out of argv and files.
const { CEDAR_TEST_PRISMA_CONFIG: configPath, DATABASE_URL: url } = process.env
if (!configPath || !url) {
  throw new Error('Missing the Prisma config or URL for the test database.')
}

const config = await loadPrismaConfig(configPath).catch(() => {
  // Errors from project code can include connection strings.
  throw new Error(
    'Unable to load the project Prisma config for the test database reset.',
  )
})
if (config.datasource?.url !== url) {
  throw new Error(
    'Prisma resolved a different datasource URL than the test database. ' +
      'Refusing to reset it. Check datasource.url in your Prisma config.',
  )
}

// Prisma resolves relative paths from the directory of its --config file.
export default {
  ...config,
  schema: await getSchemaPath(configPath),
  migrations: {
    ...config.migrations,
    path: await getMigrationsPath(configPath),
  },
  datasource: { url },
}
