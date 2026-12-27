import fs from 'node:fs'

import { parse } from '@babel/parser'
import * as t from '@babel/types'

const reservedBindings = ['process', 'module', 'require', 'defineConfig', 'env']

function isMember(node: t.Node, object: string, property: string) {
  return (
    t.isMemberExpression(node, { computed: false }) &&
    t.isIdentifier(node.object, { name: object }) &&
    t.isIdentifier(node.property, { name: property })
  )
}

function envName(node: t.Node | undefined, helpers: Set<string>) {
  if (
    t.isCallExpression(node) &&
    helpers.has('env') &&
    t.isIdentifier(node.callee, { name: 'env' }) &&
    node.arguments.length === 1 &&
    t.isStringLiteral(node.arguments[0])
  ) {
    return node.arguments[0].value
  }
  if (
    t.isMemberExpression(node, { computed: false }) &&
    isMember(node.object, 'process', 'env') &&
    t.isIdentifier(node.property)
  ) {
    return node.property.name
  }
  return undefined
}

// A sibling initializer could change process.env before the URL is read.
function fields(node: t.Node | undefined, helpers: Set<string>) {
  if (!t.isObjectExpression(node)) {
    return
  }

  const values = new Map<string, t.Node>()
  for (const prop of node.properties) {
    if (!t.isObjectProperty(prop) || prop.computed) {
      return
    }
    if (!t.isIdentifier(prop.key) && !t.isStringLiteral(prop.key)) {
      return
    }
    const key = t.isIdentifier(prop.key) ? prop.key.name : prop.key.value
    if (key === '__proto__' || values.has(key)) {
      return
    }
    const value = prop.value
    if (
      !t.isStringLiteral(value) &&
      !(
        t.isArrayExpression(value) &&
        value.elements.every((item) => t.isStringLiteral(item))
      ) &&
      !t.isBooleanLiteral(value) &&
      !t.isNumericLiteral(value) &&
      !envName(value, helpers) &&
      !fields(value, helpers)
    ) {
      return
    }
    values.set(key, value)
  }
  return values
}

function getConfig(statements: t.Statement[], helpers: Set<string>) {
  const last = statements.pop()
  let config: t.Node | undefined
  if (t.isExportDefaultDeclaration(last)) {
    config = last.declaration
  } else if (
    t.isExpressionStatement(last) &&
    t.isAssignmentExpression(last.expression, { operator: '=' }) &&
    isMember(last.expression.left, 'module', 'exports')
  ) {
    config = last.expression.right
  }

  // A named config must be exported immediately after its declaration.
  if (t.isIdentifier(config)) {
    const declaration = statements.pop()
    if (
      reservedBindings.includes(config.name) ||
      !t.isVariableDeclaration(declaration, { kind: 'const' }) ||
      declaration.declarations.length !== 1 ||
      !t.isIdentifier(declaration.declarations[0].id, { name: config.name })
    ) {
      return
    }
    config = declaration.declarations[0].init ?? undefined
  }

  const checks = new Set<string>()
  for (const statement of statements) {
    if (
      t.isImportDeclaration(statement, { importKind: 'value' }) &&
      statement.source.value === 'prisma/config' &&
      statement.specifiers.length
    ) {
      for (const specifier of statement.specifiers) {
        const name = specifier.local.name
        if (
          !t.isImportSpecifier(specifier) ||
          specifier.importKind === 'type' ||
          !t.isIdentifier(specifier.imported, { name }) ||
          !['defineConfig', 'env'].includes(name)
        ) {
          return
        }
        helpers.add(name)
      }
      continue
    }

    if (
      t.isVariableDeclaration(statement, { kind: 'const' }) &&
      statement.declarations.length === 1
    ) {
      const { id, init } = statement.declarations[0]
      if (
        t.isObjectPattern(id) &&
        t.isCallExpression(init) &&
        t.isIdentifier(init.callee, { name: 'require' }) &&
        init.arguments.length === 1 &&
        t.isStringLiteral(init.arguments[0], { value: 'prisma/config' })
      ) {
        for (const prop of id.properties) {
          if (
            !t.isObjectProperty(prop, { shorthand: true }) ||
            !t.isIdentifier(prop.value) ||
            !['defineConfig', 'env'].includes(prop.value.name)
          ) {
            return
          }
          helpers.add(prop.value.name)
        }
        continue
      }

      if (
        t.isIdentifier(id) &&
        !reservedBindings.includes(id.name) &&
        envName(init ?? undefined, helpers)
      ) {
        checks.add(id.name)
        continue
      }
    }

    // Cedar projects can assert that a default environment value was loaded.
    if (
      t.isIfStatement(statement) &&
      !statement.alternate &&
      t.isBinaryExpression(statement.test, { operator: '!==' }) &&
      t.isIdentifier(statement.test.left) &&
      checks.has(statement.test.left.name) &&
      t.isStringLiteral(statement.test.right) &&
      t.isBlockStatement(statement.consequent) &&
      statement.consequent.body.length === 1 &&
      t.isThrowStatement(statement.consequent.body[0])
    ) {
      continue
    }
    return
  }

  if (
    t.isCallExpression(config) &&
    helpers.has('defineConfig') &&
    t.isIdentifier(config.callee, { name: 'defineConfig' }) &&
    config.arguments.length === 1
  ) {
    return config.arguments[0]
  }
  return config
}

/** Read a direct datasource URL reference without running the project's config. */
export function getPrismaDatasourceUrlEnvVar(
  configPath: string,
): string | undefined {
  try {
    const { program } = parse(fs.readFileSync(configPath, 'utf8'), {
      sourceType: 'unambiguous',
      plugins: ['typescript'],
    })
    const helpers = new Set<string>()
    const config = getConfig(program.body, helpers)
    const datasource = fields(config, helpers)?.get('datasource')
    const name = envName(fields(datasource, helpers)?.get('url'), helpers)

    // The reset command gives this variable the test URL. Limit overrides
    // to database keys so the URL can't replace child process settings.
    if (
      name &&
      /^[a-z_][a-z0-9_]*$/i.test(name) &&
      /(_URL|_URI|_DB|(^|_)(DSN|CONNECTION_STRING))$/i.test(name) &&
      !/^(CEDAR|NODE|npm|YARN)_/i.test(name)
    ) {
      return name
    }
  } catch {
    // Missing and malformed configs both leave the reset target unknown.
  }
  return undefined
}
