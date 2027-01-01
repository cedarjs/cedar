import fs from 'node:fs'
import path from 'node:path'

import { applyBlogPostCellCodemod } from './codemods/blogPostCell.ts'
import { applyBlogPostsCellCodemod } from './codemods/blogPostsCell.ts'
import {
  addValidateUniquenessToPosts,
  uniquePostTitles,
} from './codemods/posts.mts'
import { contactTask } from './contact-task.mts'
import { fullPath, getOutputPath } from './paths.mts'
import { getPrerenderTasks } from './prerender-tasks.mts'
import type { PackageManager } from './typing.mts'
import {
  getExecaOptions,
  applyCodemod,
  getCfwBin,
  // TODO: See if we can get rid of this and just use execa directly
  exec,
  addModel,
  createBuilder,
  withPrismaResetConsent,
} from './util.mts'

function getPagesTasks(live = false, packageManager: PackageManager = 'yarn') {
  const cedarBin = packageManager === 'npm' ? 'npx' : packageManager

  // Passing 'web' here to test executing 'yarn cedar' in the /web directory
  // to make sure it works as expected. We do the same for the /api directory
  // further down in this file.
  const createPage = createBuilder(`${cedarBin} cedar g page`, 'web')

  const pages = [
    {
      title: 'Creating home page',
      task: async () => {
        await createPage('home /')

        await applyCodemod(
          'homePage.js',
          fullPath('web/src/pages/HomePage/HomePage'),
        )

        // The home page renders BlogPostsCell, so this test verifies that cell
        // mock data is registered as MSW request handlers and that the cell's
        // GraphQL request is intercepted
        const testFileContent = `import { render, screen } from '@cedarjs/testing/web'

          import HomePage from './HomePage'

          describe('HomePage', () => {
            it('renders the blog posts from the cell mock', async () => {
              render(<HomePage />)

              const titles = await screen.findAllByText('Mocked title')

              expect(titles).toHaveLength(3)
            })
          })
        `

        fs.writeFileSync(
          fullPath('web/src/pages/HomePage/HomePage.test'),
          testFileContent,
        )
      },
    },
    {
      title: 'Creating about page',
      task: async () => {
        await createPage('about')

        await applyCodemod(
          'aboutPage.js',
          fullPath('web/src/pages/AboutPage/AboutPage'),
        )
      },
    },
    {
      title: 'Creating contact page',
      task: async () => {
        await createPage('contactUs /contact')

        await applyCodemod(
          'contactUsPage.js',
          fullPath('web/src/pages/ContactUsPage/ContactUsPage'),
        )
      },
    },
    {
      title: 'Creating blog post page',
      task: async () => {
        await createPage('blogPost /blog-post/{id:Int}')

        await applyCodemod(
          'blogPostPage.js',
          fullPath('web/src/pages/BlogPostPage/BlogPostPage'),
        )

        return applyCodemod(
          'updateBlogPostPageStories.js',
          fullPath('web/src/pages/BlogPostPage/BlogPostPage.stories'),
        )
      },
    },
    {
      title: 'Creating profile page',
      task: async () => {
        await createPage('profile /profile')

        // Update the profile page test
        const testFileContent = `import { render, waitFor, screen } from '@cedarjs/testing/web'

      import ProfilePage from './ProfilePage'

      describe('ProfilePage', () => {
        it('renders successfully', async () => {
          mockCurrentUser({
            email: 'danny@bazinga.com',
            id: '84849020-2b1a-4f5c-8c7d-000084849020',
            roles: 'BAZINGA',
          })

          await waitFor(async () => {
            expect(() => {
              render(<ProfilePage />)
            }).not.toThrow()
          })

          expect(await screen.findByText('danny@bazinga.com')).toBeInTheDocument()
        })
      })
      `

        fs.writeFileSync(
          fullPath('web/src/pages/ProfilePage/ProfilePage.test'),
          testFileContent,
        )

        return applyCodemod(
          'profilePage.js',
          fullPath('web/src/pages/ProfilePage/ProfilePage'),
        )
      },
    },
    {
      title: 'Creating MDX Storybook stories',
      task: () => {
        const cedarMdxStoryContent = fs.readFileSync(
          `${path.resolve(import.meta.dirname, 'codemods', 'CedarJS.mdx')}`,
        )

        fs.writeFileSync(
          fullPath('web/src/CedarJS.mdx', { addExtension: false }),
          cedarMdxStoryContent,
        )

        return
      },
    },
    {
      title: 'Creating nested cells test page',
      task: async () => {
        await createPage('waterfall {id:Int}')

        await applyCodemod(
          'waterfallPage.js',
          fullPath('web/src/pages/WaterfallPage/WaterfallPage'),
        )

        await applyCodemod(
          'updateWaterfallPageStories.js',
          fullPath('web/src/pages/WaterfallPage/WaterfallPage.stories'),
        )
      },
    },
    {
      title: 'Creating aggregated cells test page',
      task: async () => {
        await createPage('aggregatedBlogPost /aggregated-blog-post/{id:Int}')

        const templatesPath = path.join(import.meta.dirname, 'templates', 'web')
        const pageDir = 'web/src/pages/AggregatedBlogPostPage'

        for (const file of [
          'AggregatedBlogPostPage.tsx',
          'AggregatedBlogPostPage.stories.tsx',
          'AggregatedBlogPostPage.test.tsx',
        ]) {
          fs.copyFileSync(
            path.join(templatesPath, file),
            fullPath(`${pageDir}/${file}`, { addExtension: false }),
          )
        }
      },
    },
    ...(live
      ? [
          {
            title: 'Creating live query page',
            task: async () => {
              await createPage('liveQuery')

              const liveQueryPagePath = fullPath(
                'web/src/pages/LiveQueryPage/LiveQueryPage',
              )
              const pageContent = fs.readFileSync(liveQueryPagePath, 'utf8')
              const updatedContent = pageContent
                .replace(
                  /\/\/.*\nimport \{ Metadata \} from '@cedarjs\/web'/,
                  "import LivePosts from 'src/components/LivePosts'",
                )
                .replace(
                  /return \(\s*<>[\s\S]*?<\/>\s*\)/,
                  'return <LivePosts />',
                )

              fs.writeFileSync(liveQueryPagePath, updatedContent, 'utf8')
            },
          },
          {
            title: 'Creating gqlorm todo page',
            task: async () => {
              await createPage('gqlormTodos')

              const gqlormTodosPagePath = fullPath(
                'web/src/pages/GqlormTodosPage/GqlormTodosPage',
              )
              const pageContent =
                "import LiveTodos from 'src/components/LiveTodos'\n\n" +
                'const GqlormTodosPage = () => {\n' +
                '  return <LiveTodos />\n' +
                '}\n\n' +
                'export default GqlormTodosPage\n'

              fs.writeFileSync(gqlormTodosPagePath, pageContent, 'utf8')
            },
          },
        ]
      : []),
  ]

  return pages
}

export function webTasksList(
  live = false,
  packageManager: PackageManager = 'yarn',
) {
  const taskList = [
    {
      title: 'Creating pages',
      task: async () => getPagesTasks(live, packageManager),
      isNested: true,
    },
    {
      title: 'Creating layout',
      task: () => createLayout(packageManager),
    },
    {
      title: 'Creating components',
      task: () => createComponents(live, packageManager),
    },
    {
      title: 'Creating cells',
      task: () => createCells(live, packageManager),
    },
    {
      title: 'Updating cell mocks',
      task: () => updateCellMocks(),
    },
    {
      title: 'Changing routes',
      task: () => applyCodemod('routes.js', fullPath('web/src/Routes')),
    },
  ]

  if (live) {
    taskList.push({
      title: 'Adding configureGqlorm(...) to App.tsx',
      task: () => addGqlorm(),
    })
  }

  return taskList
}

// This function renames migration folders so that we don't have to deal
// with duplicates/conflicts when committing to the repo
function normalizeMigrationFolderNames() {
  const migrationsFolderPath = path.join(
    getOutputPath(),
    'api',
    'db',
    'migrations',
  )

  // Migration folders are folders which start with 14 digits because they
  // have a yyyymmddhhmmss
  const migrationFolders = fs
    .readdirSync(migrationsFolderPath)
    .filter((name) => {
      return (
        name.match(/\d{14}.+/) &&
        fs.lstatSync(path.join(migrationsFolderPath, name)).isDirectory()
      )
    })
    .sort()

  const datetime = new Date('2022-01-01T12:00:00.000Z')

  migrationFolders.forEach((name) => {
    const datetimeInCorrectFormat =
      datetime.getFullYear() +
      ('0' + (datetime.getMonth() + 1)).slice(-2) +
      ('0' + datetime.getDate()).slice(-2) +
      '120000' // Time hardcoded to 12:00:00 to limit TZ issues

    fs.renameSync(
      path.join(migrationsFolderPath, name),
      path.join(
        migrationsFolderPath,
        `${datetimeInCorrectFormat}${name.substring(14)}`,
      ),
    )

    datetime.setDate(datetime.getDate() + 1)
  })
}

interface ApiTasksOptions {
  dbAuth: 'local' | 'canary'
  linkWithLatestFwBuild?: boolean
  live?: boolean
  packageManager?: PackageManager
}

export function apiTasksList({
  dbAuth,
  linkWithLatestFwBuild = false,
  live = false,
  packageManager = 'yarn',
}: ApiTasksOptions) {
  const cedarBin = packageManager === 'npm' ? 'npx' : packageManager
  const execaOptions = getExecaOptions(getOutputPath())
  const generateScaffold = createBuilder(`${cedarBin} cedar g scaffold`)

  const taskList = [
    {
      title: 'Adding post, user and user session models to prisma',
      task: async () => {
        // Need all of them here since they have relations to each other
        const { post, user, userSession } =
          await import('./codemods/models.mts')

        await addModel(post)
        await addModel(user)
        await addModel(userSession)

        return exec(
          `${cedarBin} cedar prisma migrate dev --name create_post_user`,
          [],
          execaOptions,
        )
      },
    },
    {
      title: 'Scaffolding post',
      task: async () => {
        await generateScaffold('post')

        await addValidateUniquenessToPosts(
          fullPath('api/src/services/posts/posts'),
        )

        // Replace the random numbers in the scenario with consistent values
        await applyCodemod(
          'scenarioValueSuffix.js',
          fullPath('api/src/services/posts/posts.scenarios'),
        )

        await uniquePostTitles(
          fullPath('api/src/services/posts/posts.scenarios'),
        )
      },
    },
    {
      title: 'Adding seed script',
      task: () => {
        return applyCodemod(
          'seed.js',
          fullPath('scripts/seed.ts', { addExtension: false }),
        )
      },
    },
    ...(live
      ? [
          {
            title: 'Adding reset scripts for live tests',
            task: () => {
              const templatesPath = path.join(
                import.meta.dirname,
                'templates',
                'scripts',
              )
              const scriptsPath = fullPath('scripts')

              fs.copyFileSync(
                path.join(templatesPath, 'resetPostTitle.ts.template'),
                path.join(scriptsPath, 'resetPostTitle.ts'),
              )
              fs.copyFileSync(
                path.join(templatesPath, 'resetPostTitleLiveHook.ts.template'),
                path.join(scriptsPath, 'resetPostTitleLiveHook.ts'),
              )
            },
          },
        ]
      : []),
    {
      title: 'Adding contact model to prisma',
      task: () => contactTask({ packageManager }),
    },
    {
      title: 'Adjust dates within migration folder names',
      task: () => {
        normalizeMigrationFolderNames()
      },
    },
    {
      title: 'Add users service',
      task: async () => {
        const generateSdl = createBuilder(
          `${cedarBin} cedar g sdl --no-crud`,
          'api',
        )

        await generateSdl('user')

        await applyCodemod('usersSdl.js', fullPath('api/src/graphql/users.sdl'))

        await applyCodemod(
          'usersService.js',
          fullPath('api/src/services/users/users'),
        )

        // Replace the random numbers in the scenario with consistent values
        await applyCodemod(
          'scenarioValueSuffix.js',
          fullPath('api/src/services/users/users.scenarios'),
        )

        const test = `import { user } from './users.js'
            import type { StandardScenario } from './users.scenarios.js'

            describe('users', () => {
              scenario('returns a single user', async (scenario: StandardScenario) => {
                const result = await user({ id: scenario.user.one.id })

                expect(result).toEqual(scenario.user.one)
              })
            })`.replaceAll(/ {12}/g, '')

        fs.writeFileSync(fullPath('api/src/services/users/users.test'), test)

        return createBuilder(`${cedarBin} cedar g types`)()
      },
    },
    {
      title: 'Add dbAuth',
      task: async () =>
        addDbAuth(dbAuth === 'local', linkWithLatestFwBuild, packageManager),
    },
    {
      title: 'Add describeScenario tests',
      task: () => {
        // Copy contact.scenarios.ts, because scenario tests look for the same filename
        fs.copyFileSync(
          fullPath('api/src/services/contacts/contacts.scenarios'),
          fullPath('api/src/services/contacts/describeContacts.scenarios'),
        )

        // Create describeContacts.test.ts
        const describeScenarioFixture = path.join(
          import.meta.dirname,
          'templates',
          'api',
          'contacts.describeScenario.test.ts.template',
        )

        fs.copyFileSync(
          describeScenarioFixture,
          fullPath('api/src/services/contacts/describeContacts.test'),
        )
      },
    },
    {
      title: 'Add tests that import the database late',
      task: () => {
        fs.copyFileSync(
          fullPath('api/src/services/contacts/contacts.scenarios'),
          fullPath('api/src/services/contacts/lateDbImport.scenarios'),
        )

        fs.copyFileSync(
          path.join(
            import.meta.dirname,
            'templates',
            'api',
            'contacts.lateDbImport.test.ts.template',
          ),
          fullPath('api/src/services/contacts/lateDbImport.test'),
        )
      },
    },
    {
      // This is probably more of a web side task really, but the scaffolded
      // pages aren't generated until we get here to the api side tasks. So
      // instead of doing some up in the web side tasks, and then the rest here
      // I decided to move all of them here
      title: 'Add Prerender to Routes',
      task: async () => getPrerenderTasks(packageManager),
      isNested: true,
    },
    {
      title: 'Add context tests',
      task: () => {
        const templatePath = path.join(
          import.meta.dirname,
          'templates',
          'api',
          'context.test.ts.template',
        )
        const projectPath = path.join(
          getOutputPath(),
          'api',
          'src',
          '__tests__',
          'context.test.ts',
        )

        fs.mkdirSync(path.dirname(projectPath), { recursive: true })
        fs.writeFileSync(projectPath, fs.readFileSync(templatePath))
      },
    },
    {
      title: 'Add vitest db import tracking tests',
      task: () => {
        const templatesDir = path.join(import.meta.dirname, 'templates', 'api')
        const templatePath1 = path.join(templatesDir, '1-db-import.test.ts')
        const templatePath2 = path.join(templatesDir, '2-db-import.test.ts')
        const templatePath3 = path.join(templatesDir, '3-db-import.test.ts')

        const testsDir = path.join(getOutputPath(), 'api', 'src', '__tests__')
        const testFilePath1 = path.join(testsDir, '1-db-import.test.ts')
        const testFilePath2 = path.join(testsDir, '2-db-import.test.ts')
        const testFilePath3 = path.join(testsDir, '3-db-import.test.ts')

        fs.mkdirSync(testsDir, { recursive: true })
        fs.copyFileSync(templatePath1, testFilePath1)
        fs.copyFileSync(templatePath2, testFilePath2)
        fs.copyFileSync(templatePath3, testFilePath3)

        // I opted to add an additional vitest config file rather than modifying
        // the existing one because I wanted to keep one looking exactly the
        // same as it'll look in user's projects.
        fs.copyFileSync(
          path.join(templatesDir, 'vitest-sort.config.ts'),
          path.join(getOutputPath(), 'api', 'vitest-sort.config.ts'),
        )
      },
    },
    {
      title: 'Set up support for live queries',
      task: async () => {
        if (!live) {
          return
        }

        const setup = createBuilder(`${cedarBin} cedar setup`)
        const experimental = createBuilder(`${cedarBin} cedar experimental`)

        await setup(['realtime', '--no-examples'])
        await experimental('setup-live-queries')
      },
    },
    {
      title: 'Adding Todo model for gqlorm',
      task: async () => {
        if (!live) {
          return
        }

        const { todo } = await import('./codemods/models.mts')
        await addModel(todo)

        // Insert todo seed data before the "no seed data" placeholder block
        const seedPath = path.join(getOutputPath(), 'scripts', 'seed.ts')
        const seedContent = fs.readFileSync(seedPath, 'utf8')
        const templatePath = path.join(
          import.meta.dirname,
          'templates',
          'scripts',
          'todoSeed.ts.template',
        )
        const todoSeedTemplate = fs.readFileSync(templatePath, 'utf8')
        const newSeedContent = seedContent.replace(
          '  try {\n    // Create your database records here',
          `${todoSeedTemplate}try {\n    // Create your database records here`,
        )
        fs.writeFileSync(seedPath, newSeedContent, 'utf8')

        // The earlier normalizeMigrationFolderNames() call renamed migration
        // folders on disk, but the database's _prisma_migrations table still
        // holds the old timestamp names. Reset the database first so all
        // existing migrations are re-applied under their current names, then
        // create the Todo migration on top of a clean, in-sync baseline.
        await exec(
          `${cedarBin} cedar prisma migrate reset --force`,
          [],
          withPrismaResetConsent(execaOptions),
        )

        return exec(
          `${cedarBin} cedar prisma migrate dev --name todo-model`,
          [],
          execaOptions,
        )
      },
    },
    {
      title: 'Adjust dates within live-queries migration folder name',
      task: () => {
        if (!live) {
          return
        }

        normalizeMigrationFolderNames()
      },
    },
  ]

  return taskList
}

export async function createLayout(packageManager: PackageManager = 'yarn') {
  const cedarBin = packageManager === 'npm' ? 'npx' : packageManager
  const createLayout = createBuilder(`${cedarBin} cedar g layout`)

  await createLayout('blog')

  return applyCodemod(
    'blogLayout.js',
    fullPath('web/src/layouts/BlogLayout/BlogLayout'),
  )
}

export async function createComponents(
  live = false,
  packageManager: PackageManager = 'yarn',
) {
  const cedarBin = packageManager === 'npm' ? 'npx' : packageManager
  const createComponent = createBuilder(`${cedarBin} cedar g component`)

  await createComponent('blogPost')

  await applyCodemod(
    'blogPost.js',
    fullPath('web/src/components/BlogPost/BlogPost'),
  )

  await applyCodemod(
    'updateBlogPostTest.js',
    fullPath('web/src/components/BlogPost/BlogPost.test'),
  )

  await createComponent('author')

  await applyCodemod('author.js', fullPath('web/src/components/Author/Author'))

  await applyCodemod(
    'updateAuthorStories.js',
    fullPath('web/src/components/Author/Author.stories'),
  )

  await applyCodemod(
    'updateAuthorTest.js',
    fullPath('web/src/components/Author/Author.test'),
  )

  await createComponent('classWithClassField')

  await applyCodemod(
    'classWithClassField.ts',
    fullPath('web/src/components/ClassWithClassField/ClassWithClassField'),
  )

  if (live) {
    await createComponent('livePosts')

    const templatesPath = path.join(import.meta.dirname, 'templates', 'web')
    const templatePath = path.join(templatesPath, 'LivePosts.tsx')
    const componentPath = fullPath('web/src/components/LivePosts/LivePosts')
    fs.copyFileSync(templatePath, componentPath)

    await createComponent('liveTodos')

    const liveTodosTemplatePath = path.join(templatesPath, 'LiveTodos.tsx')
    const liveTodosComponentPath = fullPath(
      'web/src/components/LiveTodos/LiveTodos',
    )
    fs.copyFileSync(liveTodosTemplatePath, liveTodosComponentPath)
  }
}

export async function createCells(
  live = false,
  packageManager: PackageManager = 'yarn',
) {
  const cedarBin = packageManager === 'npm' ? 'npx' : packageManager
  const createCell = createBuilder(`${cedarBin} cedar g cell`)

  await createCell('blogPosts')

  const blogPostsCellPath = fullPath(
    'web/src/components/BlogPostsCell/BlogPostsCell',
  )
  const blogPostsCell = fs.readFileSync(blogPostsCellPath, 'utf8')
  const updatedBlogPostsCell = applyBlogPostsCellCodemod(blogPostsCell, live)
  fs.writeFileSync(blogPostsCellPath, updatedBlogPostsCell, 'utf8')

  await createCell('blogPost')

  const blogPostCellPath = fullPath(
    'web/src/components/BlogPostCell/BlogPostCell',
  )
  const blogPostCell = fs.readFileSync(blogPostCellPath, 'utf8')
  const updatedBlogPostCell = applyBlogPostCellCodemod(blogPostCell, live)
  fs.writeFileSync(blogPostCellPath, updatedBlogPostCell, 'utf8')

  await createCell('author')

  await applyCodemod(
    'authorCell.js',
    fullPath('web/src/components/AuthorCell/AuthorCell'),
  )

  await applyCodemod(
    'updateAuthorCellTest.js',
    fullPath('web/src/components/AuthorCell/AuthorCell.test'),
  )

  await createCell('waterfallBlogPost')

  await applyCodemod(
    'waterfallBlogPostCell.js',
    fullPath('web/src/components/WaterfallBlogPostCell/WaterfallBlogPostCell'),
  )

  // Fragment cells aren't supported by the cell generator (yet), so we create
  // them (and the cell that spreads their fragment) from templates instead
  const templatesPath = path.join(import.meta.dirname, 'templates', 'web')

  for (const cellName of ['AuthorFragmentCell', 'AggregatedBlogPostCell']) {
    const cellDir = fullPath(`web/src/components/${cellName}`, {
      addExtension: false,
    })

    fs.mkdirSync(cellDir, { recursive: true })
    fs.copyFileSync(
      path.join(templatesPath, `${cellName}.tsx`),
      path.join(cellDir, `${cellName}.tsx`),
    )
  }
}

export async function updateCellMocks() {
  await applyCodemod(
    'updateBlogPostMocks.js',
    fullPath('web/src/components/BlogPostCell/BlogPostCell.mock.ts', {
      addExtension: false,
    }),
  )

  await applyCodemod(
    'updateBlogPostMocks.js',
    fullPath('web/src/components/BlogPostsCell/BlogPostsCell.mock.ts', {
      addExtension: false,
    }),
  )

  await applyCodemod(
    'updateAuthorCellMock.js',
    fullPath('web/src/components/AuthorCell/AuthorCell.mock.ts', {
      addExtension: false,
    }),
  )

  return applyCodemod(
    'updateWaterfallBlogPostMocks.js',
    fullPath(
      'web/src/components/WaterfallBlogPostCell/WaterfallBlogPostCell.mock.ts',
      {
        addExtension: false,
      },
    ),
  )
}

async function addGqlorm() {
  const appTsxPath = path.join(fullPath('web/src/App'))
  let appTsxContent = fs.readFileSync(appTsxPath, 'utf8')

  appTsxContent = appTsxContent.replace(
    "import { FatalErrorBoundary, CedarProvider } from '@cedarjs/web'",
    "import { configureGqlorm } from '@cedarjs/gqlorm/setup'\n" +
      "import { FatalErrorBoundary, CedarProvider } from '@cedarjs/web'",
  )

  appTsxContent = appTsxContent.replace(
    "import FatalErrorPage from 'src/pages/FatalErrorPage'",
    "import FatalErrorPage from 'src/pages/FatalErrorPage'\n\n" +
      "import schema from '../../.cedar/gqlorm-schema.json' " +
      "with { type: 'json' }",
  )

  appTsxContent = appTsxContent.replace(
    'interface AppProps {',
    'configureGqlorm({ schema })\n\ninterface AppProps {',
  )

  return fs.promises.writeFile(appTsxPath, appTsxContent)
}

async function addDbAuth(
  localDbAuth: boolean,
  linkWithLatestFwBuild: boolean,
  packageManager: PackageManager = 'yarn',
) {
  const outputPath = getOutputPath()
  const cedarBin = packageManager === 'npm' ? 'npx' : packageManager
  const execaOptions = getExecaOptions(outputPath)

  // (This is really only needed for `tasks.mts`)
  const dbAuthSetupPath = path.join(
    outputPath,
    'node_modules',
    '@cedarjs',
    'auth-dbauth-setup',
  )

  // At an earlier step we run `yarn cfw project:copy` which gives us
  // auth-dbauth-setup@3.2.0 currently. We need that version to be a canary
  // version for auth-dbauth-api and auth-dbauth-web package installations to
  // work. So we remove the current version and add let `setupDbAuth()` install
  // the correct version.
  // (This step is really only needed for `tasks.mts`)
  fs.rmSync(dbAuthSetupPath, { recursive: true, force: true })

  let existingResolutions
  let projectPackageJsonPath = ''
  let projectPackageJson: { resolutions?: Record<string, string> } = {}
  let setupTgzDest = ''
  let apiTgzDest = ''
  let webTgzDest = ''

  if (localDbAuth) {
    // We want to use the latest version of the auth-dbauth-{setup,api,web}
    // packages. But they're not published yet. So let's package them up as
    // tarballs and install them using that by setting yarn resolutions

    const cedarFrameworkPath = path.join(import.meta.dirname, '../../')
    const dbAuthPackagePath = path.join(
      cedarFrameworkPath,
      'packages',
      'auth-providers',
      'dbAuth',
    )
    const setupPkg = path.join(dbAuthPackagePath, 'setup')
    const apiPkg = path.join(dbAuthPackagePath, 'api')
    const webPkg = path.join(dbAuthPackagePath, 'web')

    await Promise.all([
      exec('yarn build:pack', [], getExecaOptions(setupPkg)),
      exec('yarn build:pack', [], getExecaOptions(apiPkg)),
      exec('yarn build:pack', [], getExecaOptions(webPkg)),
    ])

    const setupTgz = path.join(setupPkg, 'cedarjs-auth-dbauth-setup.tgz')
    const apiTgz = path.join(apiPkg, 'cedarjs-auth-dbauth-api.tgz')
    const webTgz = path.join(webPkg, 'cedarjs-auth-dbauth-web.tgz')

    setupTgzDest = path.join(outputPath, 'cedarjs-auth-dbauth-setup.tgz')
    apiTgzDest = path.join(outputPath, 'cedarjs-auth-dbauth-api.tgz')
    webTgzDest = path.join(outputPath, 'cedarjs-auth-dbauth-web.tgz')

    fs.copyFileSync(setupTgz, setupTgzDest)
    fs.copyFileSync(apiTgz, apiTgzDest)
    fs.copyFileSync(webTgz, webTgzDest)

    projectPackageJsonPath = path.join(outputPath, 'package.json')
    projectPackageJson = JSON.parse(
      fs.readFileSync(projectPackageJsonPath, 'utf-8'),
    )

    existingResolutions = projectPackageJson.resolutions
      ? { ...projectPackageJson.resolutions }
      : undefined

    projectPackageJson.resolutions ??= {}
    projectPackageJson.resolutions = {
      ...projectPackageJson.resolutions,
      '@cedarjs/auth-dbauth-setup': './cedarjs-auth-dbauth-setup.tgz',
      '@cedarjs/auth-dbauth-api': './cedarjs-auth-dbauth-api.tgz',
      '@cedarjs/auth-dbauth-web': './cedarjs-auth-dbauth-web.tgz',
    }

    fs.writeFileSync(
      projectPackageJsonPath,
      JSON.stringify(projectPackageJson, null, 2),
    )

    // Run `yarn install` to have the resolutions take effect and install the
    // tarballs we copied over
    await exec(`${packageManager} install`, [], execaOptions)
  }

  const useLocalPnpmDbAuthSetup = localDbAuth && packageManager === 'pnpm'

  if (useLocalPnpmDbAuthSetup) {
    // `cedar setup auth` installs the setup package with `pnpm add -D
    // <package>@<version>`. With an explicit version, pnpm records that
    // version as is instead of applying the matching override from
    // pnpm-workspace.yaml, so it would install the published package.
    // Declaring the tarball that tarsync built as a dependency first makes the
    // CLI see the package as installed and skip its own install. The
    // package.json restored below drops this dependency again
    await exec(
      'pnpm add -D -w ./tarballs/cedarjs-auth-dbauth-setup.tgz',
      [],
      execaOptions,
    )
  }

  const useLocalNpmDbAuthSetup = localDbAuth && packageManager === 'npm'

  if (useLocalNpmDbAuthSetup) {
    // tarsync adds an override for every Cedar package, and npm rejects
    // installing a package whose spec differs from its override (EOVERRIDE).
    // `cedar setup auth` installs the setup package with `npm install -D
    // <package>@<version>`, so it would fail. `npm install ./<tarball>` fails
    // as well, because npm rewrites the path to a relative `file:` spec that
    // differs from the absolute one in the override. Declaring the dependency
    // with exactly the override's spec makes the CLI see the package as
    // installed and skip its own install. The package.json restored below
    // drops this dependency again
    const npmPackageJson = JSON.parse(
      fs.readFileSync(projectPackageJsonPath, 'utf-8'),
    )

    npmPackageJson.devDependencies = {
      ...npmPackageJson.devDependencies,
      '@cedarjs/auth-dbauth-setup':
        npmPackageJson.overrides['@cedarjs/auth-dbauth-setup'],
    }

    fs.writeFileSync(
      projectPackageJsonPath,
      JSON.stringify(npmPackageJson, null, 2),
    )

    await exec('npm install', [], execaOptions)
  }

  await exec(
    `${cedarBin} cedar setup auth dbAuth --force --no-webauthn --no-createUserModel --no-generateAuthPages`,
    [],
    execaOptions,
  )

  if (localDbAuth) {
    // Restore old resolutions
    if (existingResolutions) {
      projectPackageJson.resolutions = existingResolutions
    }

    fs.writeFileSync(
      projectPackageJsonPath,
      JSON.stringify(projectPackageJson, null, 2),
    )

    // Remove tarballs
    fs.unlinkSync(setupTgzDest)
    fs.unlinkSync(apiTgzDest)
    fs.unlinkSync(webTgzDest)
  }

  if (linkWithLatestFwBuild) {
    await exec(
      `${cedarBin} ${getCfwBin(outputPath)} project:copy`,
      [],
      execaOptions,
    )
  }

  await exec(
    `${cedarBin} cedar g dbAuth --no-webauthn --username-label=username --password-label=password`,
    [],
    execaOptions,
  )

  // update directive in contacts.sdl.ts
  const pathContactsSdl = `${getOutputPath()}/api/src/graphql/contacts.sdl.ts`
  const contentContactsSdl = fs.readFileSync(pathContactsSdl, 'utf-8')
  const resultsContactsSdl = contentContactsSdl
    .replace(
      'createContact(input: CreateContactInput!): Contact! @requireAuth',
      `createContact(input: CreateContactInput!): Contact! @skipAuth`,
    )
    .replace(
      /deleteContact\(id: Int!\): Contact! @requireAuth(?=\s)/,
      'deleteContact(id: Int!): Contact! @requireAuth(roles:["ADMIN"])',
    ) // make deleting contacts admin only
  fs.writeFileSync(pathContactsSdl, resultsContactsSdl)

  // update directive in posts.sdl.ts
  const pathPostsSdl = `${getOutputPath()}/api/src/graphql/posts.sdl.ts`
  const contentPostsSdl = fs.readFileSync(pathPostsSdl, 'utf-8')
  const resultsPostsSdl = contentPostsSdl.replace(
    /posts: \[Post!\]! @requireAuth([^}]*)@requireAuth/,
    `posts: [Post!]! @skipAuth
    post(id: Int!): Post @skipAuth`,
  ) // make posts accessible to all

  fs.writeFileSync(pathPostsSdl, resultsPostsSdl)

  // Update src/lib/auth to return roles, so tsc doesn't complain
  const libAuthPath = `${getOutputPath()}/api/src/lib/auth.ts`
  const libAuthContent = fs.readFileSync(libAuthPath, 'utf-8')

  const newLibAuthContent = libAuthContent
    .replace(
      'select: { id: true }',
      'select: { id: true, roles: true, email: true}',
    )
    .replace(
      'const currentUserRoles = context.currentUser?.roles',
      'const currentUserRoles = context.currentUser?.roles as string | string[]',
    )
  fs.writeFileSync(libAuthPath, newLibAuthContent)

  // Make the mocked user in the requireAuth test match what getCurrentUser()
  // returns, so tsc doesn't complain
  const pathRequireAuth = `${getOutputPath()}/api/src/directives/requireAuth/requireAuth.test.ts`
  const contentRequireAuth = fs.readFileSync(pathRequireAuth).toString()
  const resultsRequireAuth = contentRequireAuth.replace(
    "context: { currentUser: { id: '1' } },",
    `context: { currentUser: { id: '4c3d3e8e-2b1a-4f5c-8c7d-9e0f1a2b3c4d', roles: 'ADMIN', email: 'b@zinga.com' } },`,
  )
  fs.writeFileSync(pathRequireAuth, resultsRequireAuth)

  // add fullName input to signup form
  const pathSignupPageTs = `${getOutputPath()}/web/src/pages/SignupPage/SignupPage.tsx`
  const contentSignupPageTs = fs.readFileSync(pathSignupPageTs, 'utf-8')
  const usernameFields = contentSignupPageTs.match(
    /\s*<Label[\s\S]*?name="username"[\s\S]*?"rw-field-error" \/>/,
  )?.[0]
  const fullNameFields = usernameFields
    ?.replace(/\s*ref=\{usernameRef}/, '')
    ?.replace('autoComplete="username"', 'autoComplete="name"')
    ?.replaceAll('username', 'full-name')
    ?.replaceAll('Username', 'Full Name')

  const newContentSignupPageTs = contentSignupPageTs
    .replace(
      '<FieldError name="password" className="rw-field-error" />',
      '<FieldError name="password" className="rw-field-error" />\n' +
        fullNameFields,
    )
    // include full-name in the data we pass to `signUp()`
    .replace(
      'password: data.password',
      "password: data.password, 'full-name': data['full-name']",
    )

  fs.writeFileSync(pathSignupPageTs, newContentSignupPageTs)

  // set fullName when signing up
  const pathAuthTs = `${getOutputPath()}/api/src/functions/auth.ts`
  const contentAuthTs = fs.readFileSync(pathAuthTs).toString()
  const resultsAuthTs = contentAuthTs
    .replace('name: string', "'full-name': string")
    .replace('userAttributes: _userAttributes', 'userAttributes')
    .replace(
      '// name: userAttributes.name',
      "fullName: userAttributes?.['full-name'] ?? ''",
    )

  fs.writeFileSync(pathAuthTs, resultsAuthTs)
}
