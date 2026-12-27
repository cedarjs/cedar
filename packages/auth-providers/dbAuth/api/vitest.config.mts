import { defineConfig, configDefaults } from 'vitest/config'

export default defineConfig({
  test: {
    // Hashing passwords is slow on purpose, and CI runners can be busy
    testTimeout: 15_000,
    exclude: [...configDefaults.exclude, '**/fixtures'],
  },
})
