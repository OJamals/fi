/** Shared decorator transform for the production bundler and source-mode tests. */
import ts from 'typescript'

const DECORATOR_SYNTAX = /^\s*@[A-Za-z_$][\w$]*/m

/**
 * Lower standard decorators in TypeScript before the bundler parses a module.
 * @param code - module source.
 * @param id - bundler file identifier, optionally followed by a query string.
 * @returns the transformed code and source map, or undefined for ordinary modules.
 */
export function lowerDecorators(code: string, id: string): { code: string; map: string | undefined } | undefined {
  const query = id.indexOf('?')
  const file = query === -1 ? id : id.slice(0, query)
  if (!/\.[cm]?tsx?$/.test(file) || !DECORATOR_SYNTAX.test(code)) return
  const result = ts.transpileModule(code, {
    fileName: file,
    compilerOptions: {
      target: ts.ScriptTarget.ES2024,
      module: ts.ModuleKind.ESNext,
      ...(file.endsWith('x') ? { jsx: ts.JsxEmit.ReactJSX } : {}),
      sourceMap: true,
    },
  })
  return {
    code: result.outputText.replace(/\n?\/\/# sourceMappingURL=.*$/u, '\n'),
    map: result.sourceMapText,
  }
}
