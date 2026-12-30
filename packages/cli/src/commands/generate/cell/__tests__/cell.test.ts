globalThis.__dirname = __dirname
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  vi,
  describe,
  it,
  expect,
  test,
  beforeAll,
  beforeEach,
  afterEach,
} from 'vitest'

// Load mocks
import '../../../../lib/test'
import * as cellHandler from '../cellHandler.js'
import * as cellUtils from '../utils/utils.js'

const projectQueryFields = vi.hoisted((): string[] => [])

vi.mock('@cedarjs/internal/dist/gql', () => {
  return {
    listQueryTypeFieldsInProject: async () => projectQueryFields,
  }
})

vi.mock('@cedarjs/structure', () => {
  return {
    getProject: () => ({
      cells: [{ queryOperationName: 'AlreadyDefinedQueryName' }],
    }),
  }
})

describe('Single word files', () => {
  let singleWordFiles: Record<string, string>

  beforeAll(async () => {
    singleWordFiles = await cellHandler.files({
      name: 'User',
      tests: true,
      stories: true,
      list: false,
    })
  })

  it('returns exactly 4 files', () => {
    expect(Object.keys(singleWordFiles).length).toEqual(4)
  })

  it('creates a cell component with a single word name', () => {
    expect(
      singleWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserCell/UserCell.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  it('creates a cell test with a single word name', () => {
    expect(
      singleWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserCell/UserCell.test.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  it('creates a cell stories with a single word name', () => {
    expect(
      singleWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserCell/UserCell.stories.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  it('creates a cell mock with a single word name', () => {
    expect(
      singleWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserCell/UserCell.mock.js',
        )
      ],
    ).toMatchSnapshot()
  })
})

// Single Word Scenario: User

test('trims Cell from end of name', async () => {
  const files = await cellHandler.files({
    name: 'BazingaCell',
    tests: true,
    stories: true,
  })

  const cellCode =
    files[
      path.normalize(
        '/path/to/project/web/src/components/BazingaCell/BazingaCell.jsx',
      )
    ]

  expect(cellCode).not.toBeUndefined()
  expect(
    cellCode.split('\n').includes('export const Success = ({ bazinga }) => {'),
  ).toBeTruthy()
})

describe('Multiword files', () => {
  let multiWordFiles: Record<string, string>

  beforeAll(async () => {
    multiWordFiles = await cellHandler.files({
      name: 'UserProfile',
      tests: true,
      stories: true,
      list: false,
    })
  })

  // Multi Word Scenario: UserProfile
  it('creates a cell component with a multi word name', () => {
    expect(
      multiWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfileCell/UserProfileCell.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  it('creates a cell test with a multi word name', () => {
    expect(
      multiWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfileCell/UserProfileCell.test.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  it('creates a cell stories with a multi word name', () => {
    expect(
      multiWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfileCell/UserProfileCell.stories.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  it('creates a cell mock with a multi word name', () => {
    expect(
      multiWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfileCell/UserProfileCell.mock.js',
        )
      ],
    ).toMatchSnapshot()
  })
})

describe('Snake case words', () => {
  let snakeCaseWordFiles: Record<string, string>

  beforeAll(async () => {
    snakeCaseWordFiles = await cellHandler.files({
      name: 'user_profile',
      tests: true,
      stories: true,
      list: false,
    })
  })

  // SnakeCase Word Scenario: user_profile
  it('creates a cell component with a snakeCase word name', () => {
    expect(
      snakeCaseWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfileCell/UserProfileCell.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  it('creates a cell test with a snakeCase word name', () => {
    expect(
      snakeCaseWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfileCell/UserProfileCell.test.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  it('creates a cell stories with a snakeCase word name', () => {
    expect(
      snakeCaseWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfileCell/UserProfileCell.stories.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  it('creates a cell mock with a snakeCase word name', () => {
    expect(
      snakeCaseWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfileCell/UserProfileCell.mock.js',
        )
      ],
    ).toMatchSnapshot()
  })
})

describe('Kebab case words', () => {
  let kebabCaseWordFiles: Record<string, string>

  beforeAll(async () => {
    kebabCaseWordFiles = await cellHandler.files({
      name: 'user-profile',
      tests: true,
      stories: true,
      list: false,
    })
  })

  // KebabCase Word Scenario: user-profile
  it('creates a cell component with a kebabCase word name', () => {
    expect(
      kebabCaseWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfileCell/UserProfileCell.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  it('creates a cell test with a kebabCase word name', () => {
    expect(
      kebabCaseWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfileCell/UserProfileCell.test.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  it('creates a cell stories with a kebabCase word name', () => {
    expect(
      kebabCaseWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfileCell/UserProfileCell.stories.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  it('creates a cell mock with a kebabCase word name', () => {
    expect(
      kebabCaseWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfileCell/UserProfileCell.mock.js',
        )
      ],
    ).toMatchSnapshot()
  })
})

describe('camelCase words', () => {
  let camelCaseWordFiles: Record<string, string>

  beforeAll(async () => {
    camelCaseWordFiles = await cellHandler.files({
      name: 'userProfile',
      tests: true,
      stories: true,
      list: false,
    })
  })

  // camelCase Word Scenario: user-profile
  it('creates a cell component with a camelCase word name', () => {
    expect(
      camelCaseWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfileCell/UserProfileCell.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  it('creates a cell test with a camelCase word name', () => {
    expect(
      camelCaseWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfileCell/UserProfileCell.test.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  it('creates a cell stories with a camelCase word name', () => {
    expect(
      camelCaseWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfileCell/UserProfileCell.stories.jsx',
        )
      ],
    ).toMatchSnapshot()
  })

  it('creates a cell mock with a camelCase word name', () => {
    expect(
      camelCaseWordFiles[
        path.normalize(
          '/path/to/project/web/src/components/UserProfileCell/UserProfileCell.mock.js',
        )
      ],
    ).toMatchSnapshot()
  })
})

test("doesn't include test file when --tests is set to false", async () => {
  const withoutTestFiles = await cellHandler.files({
    name: 'User',
    tests: false,
    stories: true,
    list: false,
  })

  expect(Object.keys(withoutTestFiles)).toEqual([
    path.normalize(
      '/path/to/project/web/src/components/UserCell/UserCell.mock.js',
    ),
    path.normalize(
      '/path/to/project/web/src/components/UserCell/UserCell.stories.jsx',
    ),
    path.normalize('/path/to/project/web/src/components/UserCell/UserCell.jsx'),
  ])
})

test("doesn't include storybook file when --stories is set to false", async () => {
  const withoutStoryFiles = await cellHandler.files({
    name: 'User',
    tests: true,
    stories: false,
    list: false,
  })

  expect(Object.keys(withoutStoryFiles)).toEqual([
    path.normalize(
      '/path/to/project/web/src/components/UserCell/UserCell.mock.js',
    ),
    path.normalize(
      '/path/to/project/web/src/components/UserCell/UserCell.test.jsx',
    ),
    path.normalize('/path/to/project/web/src/components/UserCell/UserCell.jsx'),
  ])
})

test("doesn't include storybook and test files when --stories and --tests is set to false", async () => {
  const withoutTestAndStoryFiles = await cellHandler.files({
    name: 'User',
    tests: false,
    stories: false,
    list: false,
  })

  expect(Object.keys(withoutTestAndStoryFiles)).toEqual([
    path.normalize('/path/to/project/web/src/components/UserCell/UserCell.jsx'),
  ])
})

test('generates list cells if list flag passed in', async () => {
  const listFlagPassedIn = await cellHandler.files({
    name: 'Member',
    tests: true,
    stories: true,
    list: true,
  })

  const CELL_PATH = path.normalize(
    '/path/to/project/web/src/components/MembersCell/MembersCell.jsx',
  )

  const TEST_PATH = path.normalize(
    '/path/to/project/web/src/components/MembersCell/MembersCell.test.jsx',
  )

  const STORY_PATH = path.normalize(
    '/path/to/project/web/src/components/MembersCell/MembersCell.stories.jsx',
  )

  const MOCK_PATH = path.normalize(
    '/path/to/project/web/src/components/MembersCell/MembersCell.mock.js',
  )

  // Check the file names
  expect(Object.keys(listFlagPassedIn)).toEqual([
    MOCK_PATH,
    TEST_PATH,
    STORY_PATH,
    CELL_PATH,
  ])

  // Check the contents
  expect(listFlagPassedIn[CELL_PATH]).toMatchSnapshot()
  expect(listFlagPassedIn[TEST_PATH]).toMatchSnapshot()
  expect(listFlagPassedIn[STORY_PATH]).toMatchSnapshot()
  expect(listFlagPassedIn[MOCK_PATH]).toMatchSnapshot()
})

test('generates list cells if name is plural', async () => {
  const listInferredFromName = await cellHandler.files({
    name: 'Members',
    tests: true,
    stories: true,
  })

  const CELL_PATH = path.normalize(
    '/path/to/project/web/src/components/MembersCell/MembersCell.jsx',
  )

  const TEST_PATH = path.normalize(
    '/path/to/project/web/src/components/MembersCell/MembersCell.test.jsx',
  )

  const STORY_PATH = path.normalize(
    '/path/to/project/web/src/components/MembersCell/MembersCell.stories.jsx',
  )

  const MOCK_PATH = path.normalize(
    '/path/to/project/web/src/components/MembersCell/MembersCell.mock.js',
  )

  // Check the file names
  expect(Object.keys(listInferredFromName)).toEqual([
    MOCK_PATH,
    TEST_PATH,
    STORY_PATH,
    CELL_PATH,
  ])

  // Check the contents
  expect(listInferredFromName[CELL_PATH]).toMatchSnapshot()
})

test('TypeScript: generates list cells if list flag passed in', async () => {
  const findDataByIdTypeScript = await cellHandler.files({
    name: 'Bazinga',
    tests: true,
    stories: true,
    typescript: true,
  })

  const CELL_PATH = path.normalize(
    '/path/to/project/web/src/components/BazingaCell/BazingaCell.tsx',
  )

  const TEST_PATH = path.normalize(
    '/path/to/project/web/src/components/BazingaCell/BazingaCell.test.tsx',
  )

  const STORY_PATH = path.normalize(
    '/path/to/project/web/src/components/BazingaCell/BazingaCell.stories.tsx',
  )

  const MOCK_PATH = path.normalize(
    '/path/to/project/web/src/components/BazingaCell/BazingaCell.mock.ts',
  )

  // Check the file names
  expect(Object.keys(findDataByIdTypeScript)).toEqual([
    MOCK_PATH,
    TEST_PATH,
    STORY_PATH,
    CELL_PATH,
  ])

  // Check the contents
  expect(findDataByIdTypeScript[CELL_PATH]).toMatchSnapshot()
  expect(findDataByIdTypeScript[TEST_PATH]).toMatchSnapshot()
  expect(findDataByIdTypeScript[STORY_PATH]).toMatchSnapshot()
  expect(findDataByIdTypeScript[MOCK_PATH]).toMatchSnapshot()
})

test('TypeScript: generates list cells if name is plural', async () => {
  const listInferredFromNameTypeScript = await cellHandler.files({
    name: 'Members',
    tests: true,
    stories: true,
    typescript: true,
  })

  const CELL_PATH = path.normalize(
    '/path/to/project/web/src/components/MembersCell/MembersCell.tsx',
  )

  const TEST_PATH = path.normalize(
    '/path/to/project/web/src/components/MembersCell/MembersCell.test.tsx',
  )

  const STORY_PATH = path.normalize(
    '/path/to/project/web/src/components/MembersCell/MembersCell.stories.tsx',
  )

  const MOCK_PATH = path.normalize(
    '/path/to/project/web/src/components/MembersCell/MembersCell.mock.ts',
  )

  // Check the file names
  expect(Object.keys(listInferredFromNameTypeScript)).toEqual([
    MOCK_PATH,
    TEST_PATH,
    STORY_PATH,
    CELL_PATH,
  ])

  // Check the contents
  expect(listInferredFromNameTypeScript[CELL_PATH]).toMatchSnapshot()
})

test('"equipment" with list flag', async () => {
  const modelPluralMatchesSingularWithList = await cellHandler.files({
    name: 'equipment',
    tests: true,
    stories: true,
    list: true,
  })

  const CELL_PATH = path.normalize(
    '/path/to/project/web/src/components/EquipmentListCell/EquipmentListCell.jsx',
  )

  const TEST_PATH = path.normalize(
    '/path/to/project/web/src/components/EquipmentListCell/EquipmentListCell.test.jsx',
  )

  const STORY_PATH = path.normalize(
    '/path/to/project/web/src/components/EquipmentListCell/EquipmentListCell.stories.jsx',
  )

  const MOCK_PATH = path.normalize(
    '/path/to/project/web/src/components/EquipmentListCell/EquipmentListCell.mock.js',
  )

  // Check the file names
  expect(Object.keys(modelPluralMatchesSingularWithList)).toEqual([
    MOCK_PATH,
    TEST_PATH,
    STORY_PATH,
    CELL_PATH,
  ])

  // Check the contents
  expect(modelPluralMatchesSingularWithList[CELL_PATH]).toMatchSnapshot()
})

test('"equipment" withOUT list flag should find equipment by id', async () => {
  const modelPluralMatchesSingularWithoutList = await cellHandler.files({
    name: 'equipment',
    tests: true,
    stories: true,
    list: false,
  })

  const CELL_PATH = path.normalize(
    '/path/to/project/web/src/components/EquipmentCell/EquipmentCell.jsx',
  )

  const TEST_PATH = path.normalize(
    '/path/to/project/web/src/components/EquipmentCell/EquipmentCell.test.jsx',
  )

  const STORY_PATH = path.normalize(
    '/path/to/project/web/src/components/EquipmentCell/EquipmentCell.stories.jsx',
  )

  const MOCK_PATH = path.normalize(
    '/path/to/project/web/src/components/EquipmentCell/EquipmentCell.mock.js',
  )

  // Check the file names
  expect(Object.keys(modelPluralMatchesSingularWithoutList)).toEqual([
    MOCK_PATH,
    TEST_PATH,
    STORY_PATH,
    CELL_PATH,
  ])

  // Check the contents
  expect(modelPluralMatchesSingularWithoutList[CELL_PATH]).toMatchSnapshot()
})

test('generates a cell with a string primary id key', async () => {
  const modelWithStringId = await cellHandler.files({
    name: 'address',
    tests: true,
    stories: true,
    list: false,
  })

  const CELL_PATH = path.normalize(
    '/path/to/project/web/src/components/AddressCell/AddressCell.jsx',
  )

  const TEST_PATH = path.normalize(
    '/path/to/project/web/src/components/AddressCell/AddressCell.test.jsx',
  )

  const STORY_PATH = path.normalize(
    '/path/to/project/web/src/components/AddressCell/AddressCell.stories.jsx',
  )

  const MOCK_PATH = path.normalize(
    '/path/to/project/web/src/components/AddressCell/AddressCell.mock.js',
  )

  // Check the file names
  expect(Object.keys(modelWithStringId)).toEqual([
    MOCK_PATH,
    TEST_PATH,
    STORY_PATH,
    CELL_PATH,
  ])

  // Check the contents
  expect(modelWithStringId[CELL_PATH]).toMatchSnapshot()
  expect(modelWithStringId[TEST_PATH]).toMatchSnapshot()
  expect(modelWithStringId[STORY_PATH]).toMatchSnapshot()
  expect(modelWithStringId[MOCK_PATH]).toMatchSnapshot()
})

test('generates list a cell with a string primary id keys', async () => {
  const modelWithStringIdList = await cellHandler.files({
    name: 'address',
    tests: true,
    stories: true,
    list: true,
  })

  const CELL_PATH = path.normalize(
    '/path/to/project/web/src/components/AddressesCell/AddressesCell.jsx',
  )

  const TEST_PATH = path.normalize(
    '/path/to/project/web/src/components/AddressesCell/AddressesCell.test.jsx',
  )

  const STORY_PATH = path.normalize(
    '/path/to/project/web/src/components/AddressesCell/AddressesCell.stories.jsx',
  )

  const MOCK_PATH = path.normalize(
    '/path/to/project/web/src/components/AddressesCell/AddressesCell.mock.js',
  )

  // Check the file names
  expect(Object.keys(modelWithStringIdList)).toEqual([
    MOCK_PATH,
    TEST_PATH,
    STORY_PATH,
    CELL_PATH,
  ])

  // Check the contents
  expect(modelWithStringIdList[CELL_PATH]).toMatchSnapshot()
  expect(modelWithStringIdList[TEST_PATH]).toMatchSnapshot()
  expect(modelWithStringIdList[STORY_PATH]).toMatchSnapshot()
  expect(modelWithStringIdList[MOCK_PATH]).toMatchSnapshot()
})

describe('Custom query names', () => {
  test('Accepts custom query names', async () => {
    const generatedFiles = await cellHandler.files({
      name: 'Clues',
      tests: false,
      stories: false,
      query: 'FindBluesClues',
    })

    const CELL_PATH = path.normalize(
      '/path/to/project/web/src/components/CluesCell/CluesCell.jsx',
    )

    expect(generatedFiles[CELL_PATH]).toContain('query FindBluesClues {')
  })

  test('Throws if a duplicated query name is used', async () => {
    await expect(
      cellHandler.files({
        name: 'Clues',
        tests: false,
        stories: false,
        query: 'AlreadyDefinedQueryName',
      }),
    ).rejects.toThrow(
      'Specified query name: "AlreadyDefinedQueryName" is not unique',
    )
  })
})

describe('Lifecycle hook flags', () => {
  const CELL_PATH = path.normalize(
    '/path/to/project/web/src/components/UserCell/UserCell.jsx',
  )

  const CELL_PATH_TS = path.normalize(
    '/path/to/project/web/src/components/UserCell/UserCell.tsx',
  )

  const LIST_CELL_PATH = path.normalize(
    '/path/to/project/web/src/components/UsersCell/UsersCell.jsx',
  )

  test('does not include beforeQuery, afterQuery or isEmpty by default', async () => {
    const files = await cellHandler.files({
      name: 'User',
      tests: false,
      stories: false,
      list: false,
    })

    expect(files[CELL_PATH]).not.toContain('beforeQuery')
    expect(files[CELL_PATH]).not.toContain('afterQuery')
    expect(files[CELL_PATH]).not.toContain('isEmpty')
  })

  test('includes a typed beforeQuery stub when --before-query is passed', async () => {
    const files = await cellHandler.files({
      name: 'User',
      tests: false,
      stories: false,
      list: false,
      typescript: true,
      beforeQuery: true,
    })

    expect(files[CELL_PATH_TS]).toMatchSnapshot()
  })

  test('includes a typed afterQuery stub when --after-query is passed', async () => {
    const files = await cellHandler.files({
      name: 'User',
      tests: false,
      stories: false,
      list: false,
      typescript: true,
      afterQuery: true,
    })

    expect(files[CELL_PATH_TS]).toMatchSnapshot()
  })

  test('includes a typed isEmpty stub when --is-empty is passed', async () => {
    const files = await cellHandler.files({
      name: 'User',
      tests: false,
      stories: false,
      list: false,
      typescript: true,
      isEmpty: true,
    })

    expect(files[CELL_PATH_TS]).toMatchSnapshot()
  })

  test('includes all three stubs when all flags are passed', async () => {
    const files = await cellHandler.files({
      name: 'User',
      tests: false,
      stories: false,
      list: false,
      typescript: true,
      beforeQuery: true,
      afterQuery: true,
      isEmpty: true,
    })

    expect(files[CELL_PATH_TS]).toMatchSnapshot()
  })

  test('strips types from stubs when generating JavaScript', async () => {
    const files = await cellHandler.files({
      name: 'User',
      tests: false,
      stories: false,
      list: false,
      beforeQuery: true,
      afterQuery: true,
      isEmpty: true,
    })

    expect(files[CELL_PATH]).toMatchSnapshot()
  })

  test('works for list cells too', async () => {
    const files = await cellHandler.files({
      name: 'Users',
      tests: false,
      stories: false,
      list: true,
      beforeQuery: true,
      afterQuery: true,
      isEmpty: true,
    })

    expect(files[LIST_CELL_PATH]).toMatchSnapshot()
  })
})

describe('Fragment cells', () => {
  const CELL_PATH = path.normalize(
    '/path/to/project/web/src/components/AuthorBioCell/AuthorBioCell.tsx',
  )

  const TEST_PATH = path.normalize(
    '/path/to/project/web/src/components/AuthorBioCell/AuthorBioCell.test.tsx',
  )

  const STORY_PATH = path.normalize(
    '/path/to/project/web/src/components/AuthorBioCell/AuthorBioCell.stories.tsx',
  )

  const MOCK_PATH = path.normalize(
    '/path/to/project/web/src/components/AuthorBioCell/AuthorBioCell.mock.ts',
  )

  test('generates a FRAGMENT cell for the given GraphQL type', async () => {
    const generatedFiles = await cellHandler.files({
      name: 'AuthorBio',
      typescript: true,
      tests: true,
      stories: true,
      fragment: 'User',
    })

    expect(Object.keys(generatedFiles)).toEqual([
      MOCK_PATH,
      TEST_PATH,
      STORY_PATH,
      CELL_PATH,
    ])

    expect(generatedFiles[CELL_PATH]).toMatchSnapshot()
    expect(generatedFiles[TEST_PATH]).toMatchSnapshot()
    expect(generatedFiles[STORY_PATH]).toMatchSnapshot()
    expect(generatedFiles[MOCK_PATH]).toMatchSnapshot()
  })

  test('strips types from a FRAGMENT cell when generating JavaScript', async () => {
    const generatedFiles = await cellHandler.files({
      name: 'AuthorBio',
      tests: false,
      stories: false,
      fragment: 'User',
    })

    const jsCellPath = path.normalize(
      '/path/to/project/web/src/components/AuthorBioCell/AuthorBioCell.jsx',
    )

    expect(generatedFiles[jsCellPath]).toMatchSnapshot()
  })

  test('includes afterQuery and isEmpty stubs when passed', async () => {
    const generatedFiles = await cellHandler.files({
      name: 'AuthorBio',
      typescript: true,
      tests: false,
      stories: false,
      fragment: 'User',
      afterQuery: true,
      isEmpty: true,
    })

    expect(generatedFiles[CELL_PATH]).toMatchSnapshot()
  })

  test('names the data prop like the runtime does for the fragment type', async () => {
    const generatedFiles = await cellHandler.files({
      name: 'AuthorBio',
      typescript: true,
      tests: false,
      stories: false,
      fragment: 'Foo2d',
    })

    const cell = generatedFiles[CELL_PATH]

    expect(cell).toContain('fragment AuthorBioCellFragment on Foo2d {')
    expect(cell).toContain('CellSuccessProps<{ foo2d: AuthorBioCellFragment }>')
  })

  test('throws when combined with --list', async () => {
    await expect(
      cellHandler.files({
        name: 'AuthorBio',
        tests: false,
        stories: false,
        fragment: 'User',
        list: true,
      }),
    ).rejects.toThrow('--list flag cannot be combined with --fragment')
  })

  test('throws when combined with --before-query', async () => {
    await expect(
      cellHandler.files({
        name: 'AuthorBio',
        tests: false,
        stories: false,
        fragment: 'User',
        beforeQuery: true,
      }),
    ).rejects.toThrow('--before-query flag cannot be combined with --fragment')
  })

  test('throws when combined with --query', async () => {
    await expect(
      cellHandler.files({
        name: 'AuthorBio',
        tests: false,
        stories: false,
        fragment: 'User',
        query: 'FindAuthorBio',
      }),
    ).rejects.toThrow('--query flag cannot be combined with --fragment')
  })
})

describe('Cells with a name that ends with the name of a model', () => {
  afterEach(() => {
    projectQueryFields.length = 0
  })

  const getFiles = async (name: string, list = false) => {
    const files = await cellHandler.files({
      name,
      list,
      typescript: true,
      tests: true,
      stories: false,
    })
    const findFile = (suffix: string) =>
      Object.entries(files).find(([file]) => file.endsWith(suffix))?.[1]

    return {
      cell: findFile('Cell.tsx'),
      test: findFile('Cell.test.tsx'),
      mock: findFile('Cell.mock.ts'),
    }
  }

  test('queries the model, with the id type of the model', async () => {
    const { cell, test, mock } = await getFiles('EditAddress')

    expect(cell).toContain('query FindEditAddressQuery($id: String!)')
    expect(cell).toContain('editAddress: address(id: $id) {')
    expect(test).toContain(
      "<Success id={'42'} editAddress={standard().editAddress} />",
    )
    expect(mock).toContain("__typename: 'Address' as const")
    expect(mock).toContain("id: '42'")
    expect(mock).toContain("street: 'String'")
  })

  test('queries all rows of the model in list cells', async () => {
    const { cell, mock } = await getFiles('LatestAddresses')

    expect(cell).toContain('latestAddresses: addresses {')
    expect(mock).toContain("__typename: 'Address' as const")
  })

  test('supports the list flag', async () => {
    const { cell } = await getFiles('LatestAddress', true)

    expect(cell).toContain('latestAddresses: addresses {')
  })

  test('picks the model with the longest name', async () => {
    const { cell } = await getFiles('edit-user-profile')

    expect(cell).toContain('editUserProfile: userProfile(id: $id) {')
  })

  test('uses the query with the same name as the cell if there is one', async () => {
    projectQueryFields.push('homeAddress')

    const { cell, mock } = await getFiles('HomeAddress')

    expect(cell).toContain('homeAddress: homeAddress(id: $id) {')
    expect(mock).toContain("__typename: 'Address' as const")
  })

  test('only matches whole words', async () => {
    const { cell } = await getFiles('Superuser')

    expect(cell).toContain('superuser: superuser(id: $id) {')
  })
})

describe('the message when types are not generated', () => {
  const getSkipMessage = async (name: string) => {
    const task = { skip: vi.fn() }

    await cellHandler.generateTypesTask({ name }, task)

    return task.skip.mock.calls[0]?.[0]
  }

  test('suggests generating the SDL for the model', async () => {
    expect(await getSkipMessage('EditAddress')).toMatch(
      /"address" isn't a query .* run 'yarn cedar generate sdl Address'/,
    )
  })

  test('says to change the query when there is no model', async () => {
    const message = await getSkipMessage('Dashboard')

    expect(message).toMatch(/"dashboard" isn't a query .* in DashboardCell/)
    expect(message).not.toContain('generate sdl')
  })
})

describe('Fragment cells for models with a string id', () => {
  test('uses the id type and the fields of the model in the mock', async () => {
    const files = await cellHandler.files({
      name: 'AddressCard',
      typescript: true,
      tests: true,
      stories: false,
      fragment: 'Address',
    })
    const mock = Object.entries(files).find(([file]) =>
      file.endsWith('.mock.ts'),
    )?.[1]

    expect(mock).toContain("id: '42'")
    expect(mock).toContain("street: 'String'")
  })

  test('selects the id field of the model', async () => {
    const files = await cellHandler.files({
      name: 'CustomIdFieldCard',
      typescript: true,
      tests: false,
      stories: false,
      fragment: 'CustomIdField',
    })

    expect(Object.values(files)[0]).toMatch(/on CustomIdField {\s+uuid\s+}/)
  })
})

describe('getMockFields', () => {
  const field = {
    name: 'field',
    type: 'String',
    kind: 'scalar',
    isId: false,
    isList: false,
  }

  let projectDir: string

  beforeEach(() => {
    projectDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cedar-cell-test-'))
    fs.writeFileSync(path.join(projectDir, 'cedar.toml'), '')
    vi.stubEnv('CEDAR_CWD', projectDir)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    fs.rmSync(projectDir, { recursive: true })
  })

  test('has a value for every kind of field in the generated SDL', () => {
    const mockFields = cellUtils.getMockFields({
      name: 'Everything',
      fields: [
        { ...field, name: 'id', isId: true },
        { ...field, name: 'title' },
        { ...field, name: 'contactEmail' },
        { ...field, name: 'done', type: 'Boolean' },
        { ...field, name: 'count', type: 'Int' },
        { ...field, name: 'bigCount', type: 'BigInt' },
        { ...field, name: 'ratio', type: 'Float' },
        { ...field, name: 'price', type: 'Decimal' },
        { ...field, name: 'createdAt', type: 'DateTime' },
        { ...field, name: 'settings', type: 'Json' },
        { ...field, name: 'thumbnail', type: 'Bytes' },
        { ...field, name: 'tags', isList: true },
        {
          ...field,
          name: 'color',
          type: 'Color',
          kind: 'enum',
          enumValues: [{ name: 'RED' }, { name: 'BLUE' }],
        },
      ],
    })

    expect(mockFields.split('\n').filter(Boolean)).toEqual([
      "title: 'String',",
      "contactEmail: 'foo@bar.com',",
      'done: true,',
      'count: 1,',
      'bigCount: 1,',
      'ratio: 1.5,',
      'price: 1.5,',
      "createdAt: '2026-01-01T12:00:00.000Z',",
      "settings: { foo: 'bar' },",
      'thumbnail: new Uint8Array([1, 2, 3]),',
      "tags: ['String'],",
      "color: 'RED' as const,",
    ])
  })

  test('has Date values when the web side parses DateTime', () => {
    fs.writeFileSync(
      path.join(projectDir, 'cedar.toml'),
      '[graphql.parsedScalars]\n  DateTime = "Date"\n',
    )

    const mockFields = cellUtils.getMockFields({
      name: 'Post',
      fields: [{ ...field, name: 'createdAt', type: 'DateTime' }],
    })

    expect(mockFields).toBe(
      "createdAt: new Date('2026-01-01T12:00:00.000Z'),\n",
    )
  })

  test('leaves out relations and sensitive fields', () => {
    const mockFields = cellUtils.getMockFields({
      name: 'User',
      fields: [
        { ...field, name: 'name' },
        { ...field, name: 'hashedPassword' },
        { ...field, name: 'salt' },
        { ...field, name: 'posts', type: 'Post', kind: 'object', isList: true },
      ],
    })

    expect(mockFields).toBe("name: 'String',\n")
  })

  test('is empty without a model', () => {
    expect(cellUtils.getMockFields(undefined)).toBe('')
  })
})

describe('Custom Id Field files', () => {
  let customIdFieldFiles: Record<string, string>
  let customIdFieldListFiles: Record<string, string>

  describe('Single cell', () => {
    beforeAll(async () => {
      customIdFieldFiles = await cellHandler.files({
        name: 'CustomIdField',
        tests: true,
        stories: true,
        list: false,
      })
    })

    it('returns exactly 4 files', () => {
      expect(Object.keys(customIdFieldFiles).length).toEqual(4)
    })

    it('creates a cell component with a custom id field', () => {
      expect(
        customIdFieldFiles[
          path.normalize(
            '/path/to/project/web/src/components/CustomIdFieldCell/CustomIdFieldCell.jsx',
          )
        ],
      ).toMatchSnapshot()
    })

    it('creates a cell test with a custom id field', () => {
      expect(
        customIdFieldFiles[
          path.normalize(
            '/path/to/project/web/src/components/CustomIdFieldCell/CustomIdFieldCell.test.jsx',
          )
        ],
      ).toMatchSnapshot()
    })

    it('creates a cell stories with a custom id field', () => {
      expect(
        customIdFieldFiles[
          path.normalize(
            '/path/to/project/web/src/components/CustomIdFieldCell/CustomIdFieldCell.stories.jsx',
          )
        ],
      ).toMatchSnapshot()
    })

    it('creates a cell mock with a custom id field', () => {
      expect(
        customIdFieldFiles[
          path.normalize(
            '/path/to/project/web/src/components/CustomIdFieldCell/CustomIdFieldCell.mock.js',
          )
        ],
      ).toMatchSnapshot()
    })
  })

  describe('List cell', () => {
    beforeAll(async () => {
      customIdFieldListFiles = await cellHandler.files({
        name: 'CustomIdField',
        tests: true,
        stories: true,
        list: true,
      })
    })

    it('returns exactly 4 files', () => {
      expect(Object.keys(customIdFieldFiles).length).toEqual(4)
    })

    it('creates a cell list component with a custom id field', () => {
      expect(
        customIdFieldListFiles[
          path.normalize(
            '/path/to/project/web/src/components/CustomIdFieldsCell/CustomIdFieldsCell.jsx',
          )
        ],
      ).toMatchSnapshot()
    })

    it('creates a cell list test with a custom id field', () => {
      expect(
        customIdFieldListFiles[
          path.normalize(
            '/path/to/project/web/src/components/CustomIdFieldsCell/CustomIdFieldsCell.test.jsx',
          )
        ],
      ).toMatchSnapshot()
    })

    it('creates a cell list stories with a custom id field', () => {
      expect(
        customIdFieldListFiles[
          path.normalize(
            '/path/to/project/web/src/components/CustomIdFieldsCell/CustomIdFieldsCell.stories.jsx',
          )
        ],
      ).toMatchSnapshot()
    })

    it('creates a cell list mock with a custom id field', () => {
      expect(
        customIdFieldListFiles[
          path.normalize(
            '/path/to/project/web/src/components/CustomIdFieldsCell/CustomIdFieldsCell.mock.js',
          )
        ],
      ).toMatchSnapshot()
    })
  })
})
