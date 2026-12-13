import fs from 'node:fs'
import path from 'node:path'
import util from 'node:util'

import { getConfig, getPaths } from '@cedarjs/project-config'

/**
 * The react-server-dom-webpack version that Cedar 7.2.x lists as an optional
 * peer dependency of @cedarjs/router and @cedarjs/vite
 */
const RSDW_VERSION = '19.2.9'

/**
 * Reports a breaking change that the user has to act on, without aborting the
 * upgrade
 */
function warn(title: string, lines: string[]) {
  console.log(util.styleText('yellow', title) + '\n')

  for (const line of lines) {
    console.log(line + '\n')
  }
}

function hasDependency(packageJsonPath: string, name: string) {
  if (!fs.existsSync(packageJsonPath)) {
    return false
  }

  const packageJson: unknown = JSON.parse(
    fs.readFileSync(packageJsonPath, 'utf8'),
  )

  if (typeof packageJson !== 'object' || packageJson === null) {
    return false
  }

  return ['dependencies', 'devDependencies'].some((field) => {
    const deps: unknown = Reflect.get(packageJson, field)

    return typeof deps === 'object' && deps !== null && name in deps
  })
}

function main() {
  const projectPaths = getPaths()

  if (!getConfig().experimental?.rsc?.enabled) {
    return
  }

  const webPackageJsonPath = path.join(projectPaths.web.base, 'package.json')

  if (hasDependency(webPackageJsonPath, 'react-server-dom-webpack')) {
    return
  }

  warn('react-server-dom-webpack is not installed', [
    'Your project has experimental RSC support enabled. @cedarjs/router and\n' +
      '@cedarjs/vite list `react-server-dom-webpack` as an optional peer\n' +
      'dependency, so RSC apps declare it themselves. RSC builds and the RSC\n' +
      'server fail without it.',
    'Add it to the dependencies in web/package.json and reinstall:\n\n' +
      `    "react-server-dom-webpack": "${RSDW_VERSION}"`,
  ])
}

main()
