import { defineConfig, configDefaults } from 'vitest/config'

const TENANCY_WEB_MODULE_ID = 'virtual:cedar-testing-tenancy-web'

export default defineConfig({
  plugins: [
    {
      // The web setup file imports this module. In an app it comes from
      // `cedarVitestWebConfigPlugin`. This is what an app without tenancy gets.
      name: 'no-tenancy-web',
      resolveId: (id) => (id === TENANCY_WEB_MODULE_ID ? '\0' + id : null),
      load: (id) =>
        id === '\0' + TENANCY_WEB_MODULE_ID
          ? 'export const clearOrgClients = undefined'
          : null,
    },
  ],
  test: {
    exclude: [...configDefaults.exclude, '**/__fixtures__', '**/__typetests__'],
    environment: 'jsdom',
    // We enable globals here for use by babel-plugin-tester
    globals: true,
    setupFiles: ['vitest.setup.mts'],
  },
})
