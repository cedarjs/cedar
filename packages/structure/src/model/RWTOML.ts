import * as toml from 'smol-toml'

import { FileNode } from '../nodes.js'
import { lazy } from '../x/decorators.js'
import { err } from '../x/diagnostics.js'
import { Range_create } from '../x/Range.js'

import type { RWProject } from './RWProject.js'

export class RWTOML extends FileNode {
  constructor(
    public filePath: string,
    public parent: RWProject,
  ) {
    super()
  }
  // @lazy() get content(): TOML.JsonMap {
  //   return TOML.parse(this.text)
  // }
  // TODO: diagnostics
  @lazy() get parsedTOML() {
    return toml.parse(this.text)
  }
  @lazy() get web_includeEnvironmentVariables(): string[] | undefined {
    return this.parsedTOML?.web?.['includeEnvironmentVariables'] ?? []
  }
  *diagnostics() {
    try {
      // eslint-disable-next-line @typescript-eslint/no-unused-expressions
      this.parsedTOML
    } catch (e) {
      const pos =
        e instanceof toml.TomlError
          ? { line: e.line - 1, character: e.column - 1 }
          : { line: 0, character: 0 }
      const range = Range_create(pos, pos)
      const message = e instanceof Error ? e.message : String(e)
      // Forward the TOML parse error with correct location information
      yield err({ uri: this.uri, range }, 'TOML Parser Error: ' + message)
      return
    }
    // at this point we know that the TOML was parsed successfully
    //this.parsedTOML //?
    //const allowedTopElements = ['web', 'api']
    // TODO: check that schema is correct
  }
}
