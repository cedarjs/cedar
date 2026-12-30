globalThis.__dirname = import.meta.dirname

import type * as NodeFs from 'node:fs'
import path from 'node:path'
import vm from 'node:vm'

import { vol, fs as memfs } from 'memfs'
import { ufs } from 'unionfs'
import { vi, describe, test, expect, afterAll, beforeAll } from 'vitest'

// Load mocks
import '../../../../lib/test'

import { getDefaultArgs } from '../../../../lib/index.js'
import { getYargsDefaults } from '../../yargsCommandHelpers.js'
import * as scaffoldHandler from '../scaffoldHandler.js'

vi.mock('node:fs', async (importOriginal) => {
  const { wrapFsForUnionfs, wrapMemfsForUnionfs } =
    await import('../../../../__tests__/ufsFsProxy.js')
  const originalFs = await importOriginal<typeof NodeFs>()
  ufs.use(wrapFsForUnionfs(originalFs)).use(wrapMemfsForUnionfs(memfs))
  return { ...ufs, default: { ...ufs } }
})

vi.mock('execa')

beforeAll(() => {
  vol.fromJSON({ 'redwood.toml': '' }, '/')
})

describe('without tests', () => {
  test.each([true, false])(
    'creates no test files with typescript: %s',
    async (typescript) => {
      const files = await scaffoldHandler.files({
        ...getDefaultArgs(getYargsDefaults()),
        docs: false,
        model: 'Post',
        tests: false,
        typescript,
        nestScaffoldByModel: true,
      })
      const fileNames = Object.keys(files).map((file) => path.basename(file))

      expect(fileNames).toContain(
        typescript ? 'formatters.tsx' : 'formatters.jsx',
      )
      expect(fileNames.filter((name) => name.includes('.test.'))).toEqual([])
    },
  )
})

describe('in javascript (default) mode', () => {
  let files: Record<string, string>

  beforeAll(async () => {
    files = await scaffoldHandler.files({
      ...getDefaultArgs(getYargsDefaults()),
      docs: false,
      model: 'Post',
      tests: true,
      nestScaffoldByModel: true,
    })
  })

  test('returns exactly 20 files', async () => {
    expect(Object.keys(files).length).toEqual(20)
  })
  // SDL

  test('creates an sdl', () => {
    expect(files).toHaveProperty([
      path.normalize('/path/to/project/api/src/graphql/posts.sdl.js'),
    ])
  })

  // Service

  test('creates a service', () => {
    expect(files).toHaveProperty([
      path.normalize('/path/to/project/api/src/services/posts/posts.js'),
    ])
  })

  test('creates a service test', () => {
    expect(files).toHaveProperty([
      path.normalize('/path/to/project/api/src/services/posts/posts.test.js'),
    ])
  })

  // styles

  test('creates a stylesheet', () => {
    expect(
      files[path.normalize('/path/to/project/web/src/scaffold.css')],
    ).toMatchSnapshot()
  })

  // Layout

  test('creates a layout', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/layouts/ScaffoldLayout/ScaffoldLayout.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('creates a scaffold specific layout', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/layouts/PostsScaffoldLayout/PostsScaffoldLayout.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  // Pages

  test('creates a edit page', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/pages/Post/EditPostPage/EditPostPage.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('the edit page correctly imports the edit cell', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/pages/Post/EditPostPage/EditPostPage.jsx',
        )
      ],
    ).toMatch(`import EditPostCell from 'src/components/Post/EditPostCell'`)
  })

  test('creates a index page', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/pages/Post/PostsPage/PostsPage.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('the index page correctly imports the index cell', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/pages/Post/PostsPage/PostsPage.jsx',
        )
      ],
    ).toMatch(`import PostsCell from 'src/components/Post/PostsCell'`)
  })

  test('creates a new page', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/pages/Post/NewPostPage/NewPostPage.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('the new page correctly imports the new component', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/pages/Post/NewPostPage/NewPostPage.jsx',
        )
      ],
    ).toMatch(`import NewPost from 'src/components/Post/NewPost'`)
  })

  test('creates a show page', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/pages/Post/PostPage/PostPage.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('the show page correctly imports the show cell', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/pages/Post/PostPage/PostPage.jsx',
        )
      ],
    ).toMatch(`import PostCell from 'src/components/Post/PostCell'`)
  })

  // Cells

  test('creates an edit cell', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/components/Post/EditPostCell/EditPostCell.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('the edit cell waits for fresh data before rendering the form', () => {
    const cell =
      files[
        path.normalize(
          '/path/to/project/web/src/components/Post/EditPostCell/EditPostCell.jsx',
        )
      ]

    expect(cell).toContain('export const beforeQuery = (variables) => ({')
    expect(cell).toContain("fetchPolicy: 'network-only'")
  })

  test('the edit cell renders a new form for each record', () => {
    const cell =
      files[
        path.normalize(
          '/path/to/project/web/src/components/Post/EditPostCell/EditPostCell.jsx',
        )
      ]

    expect(cell).toMatch(/<PostForm\s+key=\{post\.id\}/)
  })

  test('the edit cell correctly imports the form', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/components/Post/EditPostCell/EditPostCell.jsx',
        )
      ],
    ).toMatch(`import PostForm from 'src/components/Post/PostForm'`)
  })

  test('creates an index cell', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/components/Post/PostsCell/PostsCell.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('the index cell correctly imports the index component', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/components/Post/PostsCell/PostsCell.jsx',
        )
      ],
    ).toMatch(`import Posts from 'src/components/Post/Posts'`)
  })

  test('creates a show cell', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/components/Post/PostCell/PostCell.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('the show cell correctly imports the show component', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/components/Post/PostCell/PostCell.jsx',
        )
      ],
    ).toMatch(`import Post from 'src/components/Post/Post'`)
  })

  // Components

  test('creates a form component', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/components/Post/PostForm/PostForm.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('the form formats a DateTime in the local timezone, so saving an unchanged form keeps the stored time', () => {
    const form =
      files[
        path.normalize(
          '/path/to/project/web/src/components/Post/PostForm/PostForm.jsx',
        )
      ]
    const source = form.match(/function formatDatetime[\s\S]*?\n}\n/)?.[0]

    expect(source).toBeDefined()

    // The generated helper is plain JavaScript, so it can be evaluated as is
    const isFormatDatetime = (
      value: unknown,
    ): value is (value: string | null | undefined) => string | undefined =>
      typeof value === 'function'
    const generatedFormatter: unknown = vm.runInNewContext(
      `${source}; formatDatetime`,
    )

    if (!isFormatDatetime(generatedFormatter)) {
      throw new Error('The generated form does not define formatDatetime')
    }

    const formatDatetime = generatedFormatter
    const stored = '2026-09-21T14:30:00.000Z'
    const originalTz = process.env.TZ

    try {
      const expectedInputValues = {
        UTC: '2026-09-21T14:30',
        'Europe/Stockholm': '2026-09-21T16:30',
        'America/New_York': '2026-09-21T10:30',
        'Asia/Kolkata': '2026-09-21T20:00',
      }

      for (const [tz, expected] of Object.entries(expectedInputValues)) {
        process.env.TZ = tz

        const inputValue = formatDatetime(stored)

        expect(inputValue).toBe(expected)
        // A `datetime-local` input's value is read back as local time when the
        // form is submitted, which is what `new Date()` does with it
        expect(new Date(expected).toISOString()).toBe(stored)
      }

      expect(formatDatetime(null)).toBeUndefined()
      expect(formatDatetime(undefined)).toBeUndefined()
      expect(formatDatetime('not a date')).toBeUndefined()
    } finally {
      if (originalTz === undefined) {
        delete process.env.TZ
      } else {
        process.env.TZ = originalTz
      }
    }
  })

  test('the form sends the stored DateTime back when its field is unchanged', () => {
    const form =
      files[
        path.normalize(
          '/path/to/project/web/src/components/Post/PostForm/PostForm.jsx',
        )
      ]
    const formatSource = form.match(/function formatDatetime[\s\S]*?\n}\n/)?.[0]
    const onSubmitSource = form.match(/const onSubmit = [\s\S]*?\n {2}}\n/)?.[0]

    expect(formatSource).toBeDefined()
    expect(onSubmitSource).toBeDefined()

    // Runs the generated `onSubmit` with the given stored post and the form
    // data that `@cedarjs/forms` produces, and returns what it passes to
    // `onSave`
    const submit = (
      post: { postedAt: string } | undefined,
      data: Record<string, unknown>,
    ) => {
      let sent: Record<string, unknown> | undefined

      vm.runInNewContext(`${formatSource}\n${onSubmitSource}\nonSubmit(data)`, {
        data,
        props: {
          post,
          onSave: (saved: Record<string, unknown>) => {
            sent = saved
          },
        },
      })

      return sent
    }

    const originalTz = process.env.TZ

    try {
      process.env.TZ = 'America/New_York'

      // The second 01:30 on the day daylight saving time ends. The form reads
      // the input's `2024-11-03T01:30` back as the first 01:30, an hour earlier
      const repeatedHour = '2024-11-03T06:30:45.123Z'
      expect(
        submit(
          { postedAt: repeatedHour },
          { postedAt: new Date('2024-11-03T01:30') },
        )?.postedAt,
      ).toBe(repeatedHour)

      // Seconds and milliseconds are not part of the input's value
      const withSeconds = '2026-09-21T14:30:45.123Z'
      expect(
        submit(
          { postedAt: withSeconds },
          { postedAt: new Date('2026-09-21T10:30') },
        )?.postedAt,
      ).toBe(withSeconds)

      // An edited field keeps the value the form read from the input
      const edited = new Date('2026-09-21T11:00')
      expect(
        submit({ postedAt: withSeconds }, { postedAt: edited })?.postedAt,
      ).toBe(edited)

      // A cleared field stays cleared
      expect(
        submit({ postedAt: withSeconds }, { postedAt: null })?.postedAt,
      ).toBeNull()

      // A new record has nothing stored to send back
      const created = new Date('2026-09-21T10:30')
      expect(submit(undefined, { postedAt: created })?.postedAt).toBe(created)
    } finally {
      if (originalTz === undefined) {
        delete process.env.TZ
      } else {
        process.env.TZ = originalTz
      }
    }
  })

  test('creates an index component', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/components/Post/Posts/Posts.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('the index component correctly imports the QUERY', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/components/Post/Posts/Posts.jsx',
        )
      ],
    ).toMatch(`import { QUERY } from 'src/components/Post/PostsCell'`)
  })

  test('creates a new component', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/components/Post/NewPost/NewPost.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('the new component correctly imports the form', async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/components/Post/NewPost/NewPost.jsx',
        )
      ],
    ).toMatch(`import PostForm from 'src/components/Post/PostForm'`)
  })

  test('creates a show component', async () => {
    expect(
      files[
        path.normalize('/path/to/project/web/src/components/Post/Post/Post.jsx')
      ],
    ).toMatchSnapshot()
  })

  test('error when no editable fields are in model', async () => {
    await expect(
      scaffoldHandler.files({
        ...getDefaultArgs(getYargsDefaults()),
        docs: false,
        model: 'NoEditableField',
        tests: true,
        nestScaffoldByModel: true,
      }),
    ).rejects.toThrow(
      'There are no editable fields in the NoEditableField model',
    )
  })

  // Routes

  test('creates a single-word name routes', async () => {
    expect(
      await scaffoldHandler.routes({
        model: 'Post',
        nestScaffoldByModel: true,
      }),
    ).toEqual([
      '<Route path="/posts/new" page={PostNewPostPage} name="newPost" />',
      '<Route path="/posts/{id:Int}/edit" page={PostEditPostPage} name="editPost" />',
      '<Route path="/posts/{id:Int}" page={PostPostPage} name="post" />',
      '<Route path="/posts" page={PostPostsPage} name="posts" />',
    ])
  })

  test('creates a multi-word name routes', async () => {
    expect(
      await scaffoldHandler.routes({
        model: 'UserProfile',
        nestScaffoldByModel: true,
      }),
    ).toEqual([
      '<Route path="/user-profiles/new" page={UserProfileNewUserProfilePage} name="newUserProfile" />',
      '<Route path="/user-profiles/{id:Int}/edit" page={UserProfileEditUserProfilePage} name="editUserProfile" />',
      '<Route path="/user-profiles/{id:Int}" page={UserProfileUserProfilePage} name="userProfile" />',
      '<Route path="/user-profiles" page={UserProfileUserProfilesPage} name="userProfiles" />',
    ])
  })

  // GraphQL queries

  test('the GraphQL in the index query does not contain object types', async () => {
    const userProfileFiles = await scaffoldHandler.files({
      docs: false,
      model: 'UserProfile',
      tests: false,
      nestScaffoldByModel: true,
    })
    const cell =
      userProfileFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfile/UserProfilesCell/UserProfilesCell.jsx',
        )
      ]
    const query = cell.match(/(userProfiles.*?\})/s)?.[1]

    expect(query).not.toMatch(/^\s+user$/m)
  })

  test('the GraphQL in the show query does not contain object types', async () => {
    const userProfileFiles = await scaffoldHandler.files({
      docs: false,
      model: 'UserProfile',
      tests: false,
      nestScaffoldByModel: true,
    })
    const cell =
      userProfileFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfile/UserProfileCell/UserProfileCell.jsx',
        )
      ]
    const query = cell.match(/(userProfile.*?\})/s)?.[1]

    expect(query).not.toMatch(/^\s+user$/m)
  })

  test('the GraphQL in the edit query does not contain object types', async () => {
    const userProfileFiles = await scaffoldHandler.files({
      docs: false,
      model: 'UserProfile',
      tests: false,
      nestScaffoldByModel: true,
    })
    const cell =
      userProfileFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfile/EditUserProfileCell/EditUserProfileCell.jsx',
        )
      ]
    const query = cell.match(/(userProfile.*?\})/s)?.[1]

    expect(query).not.toMatch(/^\s+user$/m)
  })

  // Foreign key casting

  test('creates a new component with int foreign keys converted in onSave', async () => {
    const foreignKeyFiles = await scaffoldHandler.files({
      docs: false,
      model: 'UserProfile',
      tests: false,
      nestScaffoldByModel: true,
    })

    expect(
      foreignKeyFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfile/NewUserProfile/NewUserProfile.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('creates an edit component with int foreign keys converted in onSave', async () => {
    const foreignKeyFiles = await scaffoldHandler.files({
      docs: false,
      model: 'UserProfile',
      tests: false,
      nestScaffoldByModel: true,
    })

    expect(
      foreignKeyFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfile/EditUserProfileCell/EditUserProfileCell.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  // Formatters

  test('creates a formatters function file', () => {
    expect(
      files[path.normalize('/path/to/project/web/src/lib/formatters.jsx')],
    ).toMatchSnapshot()
  })

  test('creates a formatters function test file', () => {
    expect(
      files[path.normalize('/path/to/project/web/src/lib/formatters.test.jsx')],
    ).toMatchSnapshot()
  })

  // Enums in forms

  test('generated form matches expectations', async () => {
    const files = await scaffoldHandler.files({
      ...getDefaultArgs(getYargsDefaults()),
      docs: false,
      model: 'Pixel',
      nestScaffoldByModel: true,
    })
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/components/Pixel/PixelForm/PixelForm.jsx',
        )
      ],
    ).toMatchSnapshot()
  })
})

describe('in typescript mode', () => {
  let tsFiles: Record<string, string>

  beforeAll(async () => {
    tsFiles = await scaffoldHandler.files({
      ...getDefaultArgs(getYargsDefaults()),
      docs: false,
      model: 'Post',
      typescript: true,
      tests: true,
      nestScaffoldByModel: true,
    })
  })

  test('returns exactly 20 files', () => {
    expect(Object.keys(tsFiles).length).toEqual(20)
  })

  // SDL

  test('creates an sdl', () => {
    expect(tsFiles).toHaveProperty([
      path.normalize('/path/to/project/api/src/graphql/posts.sdl.ts'),
    ])
  })

  // Service

  test('creates a service', () => {
    expect(tsFiles).toHaveProperty([
      path.normalize('/path/to/project/api/src/services/posts/posts.ts'),
    ])
  })

  test('creates a service test', () => {
    expect(tsFiles).toHaveProperty([
      path.normalize('/path/to/project/api/src/services/posts/posts.test.ts'),
    ])
  })

  // styles

  test('creates a stylesheet', () => {
    expect(
      tsFiles[path.normalize('/path/to/project/web/src/scaffold.css')],
    ).toMatchSnapshot()
  })

  // Layout

  test('creates a layout', async () => {
    expect(
      tsFiles[
        path.normalize(
          '/path/to/project/web/src/layouts/ScaffoldLayout/ScaffoldLayout.tsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('creates a scaffold specific layout', async () => {
    expect(
      tsFiles[
        path.normalize(
          '/path/to/project/web/src/layouts/PostsScaffoldLayout/PostsScaffoldLayout.tsx',
        )
      ],
    ).toMatchSnapshot()
  })

  // Pages

  test('creates a edit page', async () => {
    expect(
      tsFiles[
        path.normalize(
          '/path/to/project/web/src/pages/Post/EditPostPage/EditPostPage.tsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('creates a index page', async () => {
    expect(
      tsFiles[
        path.normalize(
          '/path/to/project/web/src/pages/Post/PostsPage/PostsPage.tsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('creates a new page', async () => {
    expect(
      tsFiles[
        path.normalize(
          '/path/to/project/web/src/pages/Post/NewPostPage/NewPostPage.tsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('creates a show page', async () => {
    expect(
      tsFiles[
        path.normalize(
          '/path/to/project/web/src/pages/Post/PostPage/PostPage.tsx',
        )
      ],
    ).toMatchSnapshot()
  })

  // Cells

  test('creates an edit cell', async () => {
    expect(
      tsFiles[
        path.normalize(
          '/path/to/project/web/src/components/Post/EditPostCell/EditPostCell.tsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('creates an index cell', async () => {
    expect(
      tsFiles[
        path.normalize(
          '/path/to/project/web/src/components/Post/PostsCell/PostsCell.tsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('creates a show cell', async () => {
    expect(
      tsFiles[
        path.normalize(
          '/path/to/project/web/src/components/Post/PostCell/PostCell.tsx',
        )
      ],
    ).toMatchSnapshot()
  })

  // Components

  test('creates a form component', async () => {
    expect(
      tsFiles[
        path.normalize(
          '/path/to/project/web/src/components/Post/PostForm/PostForm.tsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('creates an index component', async () => {
    expect(
      tsFiles[
        path.normalize(
          '/path/to/project/web/src/components/Post/Posts/Posts.tsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('creates a new component', async () => {
    expect(
      tsFiles[
        path.normalize(
          '/path/to/project/web/src/components/Post/NewPost/NewPost.tsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('creates a show component', async () => {
    expect(
      tsFiles[
        path.normalize('/path/to/project/web/src/components/Post/Post/Post.tsx')
      ],
    ).toMatchSnapshot()
  })

  // Routes

  test('creates a single-word name routes', async () => {
    expect(
      await scaffoldHandler.routes({
        model: 'Post',
        nestScaffoldByModel: true,
      }),
    ).toEqual([
      '<Route path="/posts/new" page={PostNewPostPage} name="newPost" />',
      '<Route path="/posts/{id:Int}/edit" page={PostEditPostPage} name="editPost" />',
      '<Route path="/posts/{id:Int}" page={PostPostPage} name="post" />',
      '<Route path="/posts" page={PostPostsPage} name="posts" />',
    ])
  })

  test('creates a multi-word name routes', async () => {
    expect(
      await scaffoldHandler.routes({
        model: 'UserProfile',
        nestScaffoldByModel: true,
      }),
    ).toEqual([
      '<Route path="/user-profiles/new" page={UserProfileNewUserProfilePage} name="newUserProfile" />',
      '<Route path="/user-profiles/{id:Int}/edit" page={UserProfileEditUserProfilePage} name="editUserProfile" />',
      '<Route path="/user-profiles/{id:Int}" page={UserProfileUserProfilePage} name="userProfile" />',
      '<Route path="/user-profiles" page={UserProfileUserProfilesPage} name="userProfiles" />',
    ])
  })

  // GraphQL queries

  test('the GraphQL in the index query does not contain object types', async () => {
    const userProfileFiles = await scaffoldHandler.files({
      docs: false,
      model: 'UserProfile',
      tests: false,
      nestScaffoldByModel: true,
    })
    const cell =
      userProfileFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfile/UserProfilesCell/UserProfilesCell.jsx',
        )
      ]
    const query = cell.match(/(userProfiles.*?\})/s)?.[1]

    expect(query).not.toMatch(/^\s+user$/m)
  })

  test('the GraphQL in the show query does not contain object types', async () => {
    const userProfileFiles = await scaffoldHandler.files({
      docs: false,
      model: 'UserProfile',
      tests: false,
      nestScaffoldByModel: true,
    })
    const cell =
      userProfileFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfile/UserProfileCell/UserProfileCell.jsx',
        )
      ]
    const query = cell.match(/(userProfile.*?\})/s)?.[1]

    expect(query).not.toMatch(/^\s+user$/m)
  })

  test('the GraphQL in the edit query does not contain object types', async () => {
    const userProfileFiles = await scaffoldHandler.files({
      docs: false,
      model: 'UserProfile',
      typescript: true,
      tests: false,
      nestScaffoldByModel: true,
    })
    const cell =
      userProfileFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfile/EditUserProfileCell/EditUserProfileCell.tsx',
        )
      ]
    const query = cell.match(/(userProfile.*?\})/s)?.[1]

    expect(query).not.toMatch(/^\s+user$/m)
  })

  // Foreign key casting

  test('creates a new component with int foreign keys converted in onSave', async () => {
    const foreignKeyFiles = await scaffoldHandler.files({
      docs: false,
      model: 'UserProfile',
      typescript: true,
      tests: false,
      nestScaffoldByModel: true,
    })

    expect(
      foreignKeyFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfile/NewUserProfile/NewUserProfile.tsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('creates an edit component with int foreign keys converted in onSave', async () => {
    const foreignKeyFiles = await scaffoldHandler.files({
      docs: false,
      model: 'UserProfile',
      typescript: true,
      tests: false,
      nestScaffoldByModel: true,
    })

    expect(
      foreignKeyFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfile/EditUserProfileCell/EditUserProfileCell.tsx',
        )
      ],
    ).toMatchSnapshot()
  })

  // Formatters

  test('creates a formatters function file', () => {
    expect(
      tsFiles[path.normalize('/path/to/project/web/src/lib/formatters.tsx')],
    ).toMatchSnapshot()
  })

  test('creates a formatters function test file', () => {
    expect(
      tsFiles[
        path.normalize('/path/to/project/web/src/lib/formatters.test.tsx')
      ],
    ).toMatchSnapshot()
  })

  // Enums in forms

  test('generated form matches expectations', async () => {
    const files = await scaffoldHandler.files({
      ...getDefaultArgs(getYargsDefaults()),
      docs: false,
      model: 'Pixel',
      nestScaffoldByModel: true,
      typescript: true,
    })
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/components/Pixel/PixelForm/PixelForm.tsx',
        )
      ],
    ).toMatchSnapshot()
  })
})

describe('tailwind flag', () => {
  test('set to `false` generates a scaffold.css with raw CSS', async () => {
    const files = await scaffoldHandler.files({
      ...getDefaultArgs(getYargsDefaults()),
      docs: false,
      model: 'Post',
      tailwind: false,
      nestScaffoldByModel: true,
    })

    expect(
      files[path.normalize('/path/to/project/web/src/scaffold.css')],
    ).toMatchSnapshot()
  })

  test('set to `true` generates a scaffold.css with Tailwind components', async () => {
    const files = await scaffoldHandler.files({
      ...getDefaultArgs(getYargsDefaults()),
      docs: false,
      model: 'Post',
      tailwind: true,
      nestScaffoldByModel: true,
    })

    expect(
      files[path.normalize('/path/to/project/web/src/scaffold.css')],
    ).toMatchSnapshot()
  })
})

describe("'use client' directive", () => {
  let files: Record<string, string>

  beforeAll(async () => {
    vol.fromJSON(
      { 'redwood.toml': '[experimental.rsc]\n  enabled = true' },
      '/',
    )

    files = await scaffoldHandler.files({
      ...getDefaultArgs(getYargsDefaults()),
      docs: false,
      model: 'Post',
      nestScaffoldByModel: true,
    })
  })

  test("creates a new NewPost component with the 'use client' directive", async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/components/Post/NewPost/NewPost.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test("creates a new PostCell cell with the 'use client' directive", async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/components/Post/PostCell/PostCell.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test("creates a new PostsCell cell with the 'use client' directive", async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/components/Post/PostsCell/PostsCell.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test("creates a new EditPostCell cell with the 'use client' directive", async () => {
    expect(
      files[
        path.normalize(
          '/path/to/project/web/src/components/Post/EditPostCell/EditPostCell.jsx',
        )
      ],
    ).toMatchSnapshot()
  })
})

describe('custom templates', () => {
  let tsFiles: Record<string, string>
  let originalCedarCwd: string | undefined

  beforeAll(async () => {
    originalCedarCwd = process.env.CEDAR_CWD
    process.env.CEDAR_CWD = '/path/to/project'

    vol.fromJSON(
      {
        'redwood.toml': '',
        'generatorTemplates/web/scaffold/pages/EditNamePage.tsx.template':
          'export default function CustomEditPage() { return null }',
        'generatorTemplates/web/scaffold/pages/NewNamePage.tsx.template':
          'export default function CustomNewPage() { return null }',
        'generatorTemplates/web/scaffold/pages/NamePage.tsx.template':
          'export default function CustomPage() { return null }',
        'generatorTemplates/web/scaffold/pages/NamesPage.tsx.template':
          'export default function CustomPluralPage() { return null }',
      },
      process.env.CEDAR_CWD,
    )

    tsFiles = await scaffoldHandler.files({
      force: false,
      docs: false,
      model: 'Post',
      typescript: true,
      tests: true,
      nestScaffoldByModel: true,
    })
  })

  afterAll(() => {
    vol.reset()
    process.env.CEDAR_CWD = originalCedarCwd
  })

  test('returns exactly 20 files', () => {
    expect(Object.keys(tsFiles).length).toEqual(20)
  })

  test('creates an Edit page', async () => {
    expect(
      tsFiles[
        path.normalize(
          '/path/to/project/web/src/pages/Post/EditPostPage/EditPostPage.tsx',
        )
      ],
    ).toMatchInlineSnapshot(`
      "export default function CustomEditPage() {
        return null
      }
      "
    `)
  })

  test('creates an Index page', async () => {
    expect(
      tsFiles[
        path.normalize(
          '/path/to/project/web/src/pages/Post/PostsPage/PostsPage.tsx',
        )
      ],
    ).toMatchInlineSnapshot(`
      "export default function CustomPluralPage() {
        return null
      }
      "
    `)
  })

  test('creates a New page', async () => {
    expect(
      tsFiles[
        path.normalize(
          '/path/to/project/web/src/pages/Post/NewPostPage/NewPostPage.tsx',
        )
      ],
    ).toMatchInlineSnapshot(`
      "export default function CustomNewPage() {
        return null
      }
      "
    `)
  })

  test('creates a Show page', async () => {
    expect(
      tsFiles[
        path.normalize(
          '/path/to/project/web/src/pages/Post/PostPage/PostPage.tsx',
        )
      ],
    ).toMatchInlineSnapshot(`
      "export default function CustomPage() {
        return null
      }
      "
    `)
  })

  // SDL
  // (Including this in the test just to make sure we're testing at least one
  // api-side file)

  test('creates an sdl', () => {
    expect(
      tsFiles[path.normalize('/path/to/project/api/src/graphql/posts.sdl.ts')],
    ).toMatchSnapshot()
  })

  // Layout
  // (Including this in the test just to make sure we're testing at least one
  // web-side file that we don't have a custom template for)

  test('creates a layout', async () => {
    expect(
      tsFiles[
        path.normalize(
          '/path/to/project/web/src/layouts/ScaffoldLayout/ScaffoldLayout.tsx',
        )
      ],
    ).toMatchSnapshot()
  })

  test('creates a scaffold specific layout', async () => {
    expect(
      tsFiles[
        path.normalize(
          '/path/to/project/web/src/layouts/PostsScaffoldLayout/PostsScaffoldLayout.tsx',
        )
      ],
    ).toMatchSnapshot()
  })
})

describe('custom layout templates', () => {
  let tsFiles: Record<string, string>
  let originalCedarCwd: string | undefined

  beforeAll(async () => {
    originalCedarCwd = process.env.CEDAR_CWD
    process.env.CEDAR_CWD = '/path/to/project'

    vol.fromJSON(
      {
        'redwood.toml': '',
        'generatorTemplates/web/scaffold/layouts/ScaffoldLayout.tsx.template':
          "import './ScaffoldLayout.css'\nexport default function CustomScaffoldLayout() { return null }",
        'generatorTemplates/web/scaffold/layouts/ScaffoldLayout.css.template':
          '.custom-scaffold { color: green; }',
      },
      process.env.CEDAR_CWD,
    )

    tsFiles = await scaffoldHandler.files({
      force: false,
      docs: false,
      model: 'Post',
      typescript: true,
      tests: true,
      nestScaffoldByModel: true,
    })
  })

  afterAll(() => {
    vol.reset()
    process.env.CEDAR_CWD = originalCedarCwd
  })

  test('creates every file in the custom layouts directory', () => {
    const layoutDir = '/path/to/project/web/src/layouts/ScaffoldLayout'

    expect(
      tsFiles[path.normalize(`${layoutDir}/ScaffoldLayout.tsx`)],
    ).toContain('CustomScaffoldLayout')
    expect(
      tsFiles[path.normalize(`${layoutDir}/ScaffoldLayout.css`)],
    ).toContain('.custom-scaffold')
  })

  test('falls back to the default scaffold specific layout', () => {
    expect(
      tsFiles[
        path.normalize(
          '/path/to/project/web/src/layouts/PostsScaffoldLayout/PostsScaffoldLayout.tsx',
        )
      ],
    ).toContain('PostsScaffoldLayout')
  })
})
