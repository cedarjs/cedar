import { build, defaultBuildOptions } from '@cedarjs/framework-tools'
import { generateTypesEsm } from '@cedarjs/framework-tools/generateTypes'

// Build the main entry point
await build({
  buildOptions: {
    ...defaultBuildOptions,
    tsconfig: 'tsconfig.build.json',
    format: 'esm',
    bundle: true,
    entryPoints: ['./src/web.ts'],
    packages: 'external',
  },
})

// Build the entry points that other Cedar packages import directly from dist/
await build({
  buildOptions: {
    ...defaultBuildOptions,
    tsconfig: 'tsconfig.build.json',
    format: 'esm',
    entryPoints: [
      './src/helpers.ts',
      './src/redactQueryString.ts',
      './src/serializeRequest.ts',
    ],
  },
})

await generateTypesEsm()
