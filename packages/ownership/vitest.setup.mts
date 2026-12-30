import fs from 'node:fs'

import { $ } from 'zx'

import { buildSchema } from './src/__tests__/relations/cases.js'

export default async function setup() {
  $.verbose = true
  console.log('[setup] Setting up unit test prisma db....')
  await $`yarn prisma db push --accept-data-loss --config ./src/__tests__/prisma.config.ts`
  console.log('[setup] Generating Prisma Client....')
  await $`yarn prisma generate --config ./src/__tests__/prisma.config.ts`

  console.log('[setup] Setting up the db for relations.test.ts....')
  const relations = './src/__tests__/relations'
  fs.mkdirSync(`${relations}/generated`, { recursive: true })
  fs.writeFileSync(`${relations}/generated/schema.prisma`, buildSchema())
  await $`yarn prisma db push --accept-data-loss --config ${relations}/prisma.config.ts`
  await $`yarn prisma generate --config ${relations}/prisma.config.ts`
  console.log('[setup] Done! \n')
}
