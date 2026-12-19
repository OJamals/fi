/** Desktop-only omissions from already installed production npm packages. */

/**
 * Identify CLI-only, build, and diagnostic files omitted from the immutable Desktop runtime.
 * Unrecognized assets and target runtime binaries are retained. Paths name the copied
 * node_modules tree, including nested package containers.
 * @param path - Path relative to the production node_modules directory.
 * @param target - Platform and architecture of the Electron Node runtime.
 * @param officeEngine - Engine selected from the installed kit manifest.
 * @returns Omission reason, or undefined when the entry must be copied.
 */
export function desktopRuntimeFileExclusion(
  path: string, target: { platform: NodeJS.Platform; arch: string }, officeEngine: string,
): string | undefined {
  const parts = path.split(/[\\/]/u)
  if (parts.some(part => ['.bin', '.pnpm', '.modules.yaml', '.pnpm-workspace-state-v1.json'].includes(part))) {
    return 'package-manager metadata'
  }
  const file = parts.at(-1) ?? ''
  if (/\.(?:[cm]?[jt]s|css)\.map$/u.test(file)) return 'source map'
  if (/\.d\.[cm]?ts$/u.test(file)) return 'TypeScript declaration'
  if (/\.tsbuildinfo$/u.test(file)) return 'TypeScript build cache'
  const packageParts = parts.slice(parts.lastIndexOf('node_modules') + 1)
  const nameParts = packageParts[0]?.startsWith('@') ? 2 : 1
  const name = packageParts.slice(0, nameParts).join('/')
  const entry = packageParts.slice(nameParts).join('/')
  // Product packages keep Markdown and sources: skills, references, and READMEs that Config inspection points the model at.
  const thirdParty = !name.startsWith('@deepseek-ai/') && !name.startsWith('@fi/')
  if (thirdParty && /\.md$/iu.test(file) && !/^(?:licen[cs]e|notice|copying|authors)/iu.test(file)) {
    return 'third-party Markdown documentation'
  }
  // Third-party manifests name .ts files only under the non-Node conditions source, @zod/source,
  // standard-schema-spec, types, and the browser field; the Host resolves JavaScript.
  if (thirdParty && /\.[cm]?ts$/u.test(file)) return 'third-party TypeScript source'
  if (name === '@mixmark-io/domino' && (entry === '.yarn' || entry.startsWith('.yarn/'))) return 'Domino build tooling'
  // Google selects dist/node for import and require. Keep the explicit web and tokenizer subpaths.
  if (name === '@google/genai' && (entry === 'dist/index.mjs' || entry === 'dist/index.cjs')) return 'Google SDK non-Node fallback'
  // Node selects Fontkit's main and module bundles. Pako and protobufjs load their unbundled modules.
  if (name === 'fontkit' && (entry === 'dist/browser.cjs' || entry === 'dist/browser-module.mjs')) return 'Fontkit browser bundles'
  if (name === 'pako' && /^dist\/pako(?:_deflate|_inflate)?(?:\.min)?\.js$/u.test(entry)) return 'Pako browser bundles'
  if (name === 'protobufjs' && /^dist\/(?:(?:light|minimal)\/)?protobuf(?:\.min)?\.js$/u.test(entry)) return 'Protobuf.js browser bundles'
  // All Node entry points, including fetch-blob's ponyfill fallback, use the unminified .js builds.
  if (name === 'web-streams-polyfill' && /^dist\/(?:polyfill|ponyfill)(?:\.es(?:6|2018))?\.(?:mjs|min\.js)$/u.test(entry)) {
    return 'Web Streams browser and bundler outputs'
  }
  // Node resolves the default build/src entry. The other trees target bundlers with custom conditions.
  if (name.startsWith('@opentelemetry/') && /^build\/(?:esm|esnext)(?:\/|$)/u.test(entry)) return 'OpenTelemetry bundler outputs'
  if (name === 'zod' && /^src\/.*\/(?:tests|__tests__)(?:\/|$)/u.test(entry)) return 'Zod test sources'
  if (name === '@agentclientprotocol/sdk' && entry.startsWith('dist/') && file.endsWith('.test.js')) return 'ACP SDK tests'
  if (name === 'gaxios' && /^build\/(?:cjs|esm)\/test(?:\/|$)/u.test(entry)) return 'Gaxios test fixtures'
  if (name === 'fast-uri' && (entry === 'test' || entry.startsWith('test/'))) return 'fast-uri test fixtures'
  if (name === '@deepseek-ai/dsh' && entry === 'lib/bin.js') return 'standalone CLI dispatcher'
  if (name === '@deepseek-ai/dsh-desktop-host' && entry === 'lib/cli.js') return 'retired Desktop CLI dispatcher'
  if (name.startsWith('@deepseek-ai/libreoffice-kit-')) {
    if (name !== `@deepseek-ai/libreoffice-kit-${officeEngine}`) return 'LibreOffice other platform'
  }
  if (name === 'fs-ext' && /^build\/(?:Release|Debug)\/(?:obj(?:\/|$)|fs_ext\.(?:exp|lib|pdb|iobj|ipdb)$)/u.test(entry)) {
    return 'fs-ext compiler output'
  }
  if (name === 'fs-ext' && /^build\/(?:binding\.sln|config\.gypi|fs_ext\.vcxproj(?:\.filters)?)$/u.test(entry)) {
    return 'fs-ext build configuration'
  }
  if (name === '@mixmark-io/domino' && (entry === 'test' || entry.startsWith('test/'))) return 'Domino test fixtures'
  if (name === 'node-pty' && target.platform !== 'win32' && (entry === 'third_party/conpty' || entry.startsWith('third_party/conpty/'))) {
    return 'node-pty Windows console runtime'
  }
  if (name === 'node-pty' && entry.startsWith('prebuilds/')) {
    const platform = packageParts[nameParts + 1]
    if (platform !== undefined && platform !== `${target.platform}-${target.arch}`) return 'node-pty other platform'
    if (file.endsWith('.pdb')) return 'node-pty debug symbols'
  }
  if (name === '@koromix/koffi-win32-x64' && entry === 'win32_x64/koffi.lib') return 'Koffi import library'
  // Koffi loads a prebuilt addon through JavaScript under src/koffi. Its vendored headers have separate licenses.
  if (name === 'koffi' && /\.(?:cc|hh|h|inc|S|asm|def)$/u.test(file)) return 'Koffi native build inputs'
  return undefined
}
