import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { expect, it } from 'vitest'
import { desktopRuntimeFileExclusion } from '../scripts/runtime-file-policy.ts'
import { verifyDesktopRuntime, writeDesktopRuntime } from '../src/runtime-tree.ts'
import { runtimeFixture } from './runtime-fixture.ts'

const windows = { platform: 'win32' as const, arch: 'x64' }

it('omits development artifacts while preserving executable modules, assets and license files', async () => {
  const root = mkdtempSync(join(tmpdir(), 'desktop-file-policy-'))
  const source = join(root, 'source')
  const output = join(root, 'output')
  const removed = [
    '@deepseek-ai/dsh/lib/bin.js', '@deepseek-ai/dsh-desktop-host/lib/cli.js',
    'example/index.d.ts', 'example/index.d.mts', 'example/index.d.cts',
    'example/index.js.map', 'example/index.mjs.map', 'example/index.cjs.map',
    'example/style.css.map', 'example/index.d.ts.map', 'example/index.d.mts.map',
    'example/index.d.cts.map', 'example/tsconfig.tsbuildinfo',
    'fs-ext/build/Release/obj/fs_ext/native.obj', 'fs-ext/build/Release/fs_ext.pdb',
    'fs-ext/build/Release/fs_ext.lib', 'fs-ext/build/Release/fs_ext.exp',
    'fs-ext/build/Release/fs_ext.iobj', 'fs-ext/build/Release/fs_ext.ipdb',
    'fs-ext/build/binding.sln', 'fs-ext/build/config.gypi',
    'fs-ext/build/fs_ext.vcxproj', 'fs-ext/build/fs_ext.vcxproj.filters',
    'node-pty/prebuilds/win32-arm64/conpty.node',
    'node-pty/prebuilds/linux-x64/pty.node', 'node-pty/prebuilds/darwin-x64/pty.node',
    'node-pty/prebuilds/win32-x64/conpty.pdb',
    '@koromix/koffi-win32-x64/win32_x64/koffi.lib',
    'koffi/lib/native/base/base.cc', 'koffi/vendor/node-addon-api/napi-inl.h',
    'koffi/vendor/node-api-headers/include/js_native_api.h', 'koffi/src/koffi/src/ffi.hh',
    'outer/node_modules/koffi/src/koffi/src/abi/arm64_asm.S', 'koffi/src/koffi/src/abi/x64win_asm.asm',
    'koffi/src/koffi/src/errno.inc', 'koffi/vendor/node-api-headers/def/node_api.def',
    '@agentclientprotocol/sdk/dist/server.test.js', 'outer/node_modules/@agentclientprotocol/sdk/dist/v2/acp.test.js',
    'fontkit/dist/browser.cjs', 'fontkit/dist/browser-module.mjs',
    'pako/dist/pako.js', 'pako/dist/pako_inflate.min.js', 'pako/dist/pako_deflate.js',
    'protobufjs/dist/protobuf.js', 'protobufjs/dist/minimal/protobuf.min.js', 'protobufjs/dist/light/protobuf.js',
    '@mixmark-io/domino/test/entities.html',
    '@mixmark-io/domino/.yarn/plugins/plugin.cjs', 'zod/src/v4/classic/tests/schema.test.ts',
    '@opentelemetry/sdk-trace/build/esm/index.js', 'foo/node_modules/@opentelemetry/core/build/esnext/index.js',
    '@google/genai/dist/index.cjs', 'outer/node_modules/@google/genai/dist/index.mjs',
    ...['', '.es6', '.es2018'].flatMap(suffix => [
      `web-streams-polyfill/dist/polyfill${suffix}.min.js`,
      `web-streams-polyfill/dist/polyfill${suffix}.mjs`,
      `web-streams-polyfill/dist/ponyfill${suffix}.mjs`,
    ]),
    'gaxios/build/cjs/test/request.js', 'gaxios/build/esm/test/request.js', 'fast-uri/test/uri.js',
    '@deepseek-ai/libreoffice-kit-wasm/assets/soffice.data',
    '@deepseek-ai/libreoffice-kit-darwin-arm64/bin/libreoffice-kit',
    '.modules.yaml', '.pnpm-workspace-state-v1.json', '.bin/tool', '.pnpm/cache',
    'example/source.ts', 'example/src/entry.mts', 'example/src/legacy.cts', 'zod/src/index.ts', 'zod/src/v4/core/api.ts',
    'example/README.md', 'example/docs/api.MD', 'outer/node_modules/@scope/example/CHANGELOG.md',
  ]
  const retained = [
    '@deepseek-ai/dsh/lib/profile-boot.js', '@deepseek-ai/dsh/lib/shared-chunk.js',
    '@deepseek-ai/dsh-desktop-host/lib/index.js',
    '@opentelemetry/core/build/src/index.js', '@opentelemetry/api/dist/index.mjs', 'example/build/esm/index.js',
    '@google/genai/dist/node/index.mjs', '@google/genai/dist/node/index.cjs', '@google/genai/dist/web/index.mjs',
    '@google/genai/dist/tokenizer/node.mjs', '@google/genai/dist/vertex_internal/index.cjs',
    'web-streams-polyfill/dist/polyfill.js', 'web-streams-polyfill/dist/ponyfill.es2018.js',
    'web-streams-polyfill/dist/ponyfill.es6.js', 'web-streams-polyfill/dist/other.mjs',
    'other/dist/index.cjs', 'other/dist/index.mjs', 'other/dist/polyfill.min.js',
    'example/index.js', 'example/index.cjs', 'example/index.mjs', 'example/worker.js',
    'example/test/runtime-fixture.json', 'example/LICENSE.md', 'other/license.md', 'example/NOTICE.md',
    '@deepseek-ai/dsh-agent-preset/skills/example/SKILL.md', '@deepseek-ai/dsh-agent-preset/skills/example/references/packages.md',
    '@deepseek-ai/dsh-example/README.md', '@deepseek-ai/dsh-example/README.zh.md', '@deepseek-ai/cordis/src/index.ts',
    '@fi/example/README.md', '@fi/example/src/index.ts',
    'example/locale.json', 'example/data.map', 'example/module.wasm',
    'example/package.json', 'example/LICENSE', 'example/NOTICE',
    'example/native.lib', 'example/native.obj', 'example/symbols.pdb',
    'fs-ext/build/Release/fs_ext.node', 'fs-ext/build/Release/runtime.dll',
    'node-pty/prebuilds/win32-x64/conpty.node',
    'node-pty/prebuilds/win32-x64/conpty_console_list.node',
    'node-pty/prebuilds/win32-x64/conpty/conpty.dll',
    'node-pty/prebuilds/win32-x64/conpty/OpenConsole.exe',
    'node-pty/third_party/conpty/win10-x64/OpenConsole.exe',
    '@koromix/koffi-win32-x64/win32_x64/koffi.node',
    'koffi/src/koffi/index.js', 'koffi/src/koffi/indirect.cjs', 'koffi/src/koffi/src/static.cjs',
    'koffi/vendor/node-api-headers/LICENSE', 'koffi/vendor/node-addon-api/LICENSE.md', 'koffi/LICENSE.txt',
    'koffi/build/koffi/darwin_arm64/koffi.node', 'other/lib/native/base/base.cc',
    '@agentclientprotocol/sdk/dist/acp.js', '@agentclientprotocol/sdk/dist/v2/acp.js',
    '@agentclientprotocol/sdk/schema/schema.json', 'other/dist/server.test.js',
    'fontkit/dist/main.cjs', 'fontkit/dist/module.mjs', 'other/dist/browser.cjs',
    'pako/index.js', 'pako/lib/inflate.js', 'pako/dist/extra.js',
    'protobufjs/minimal.js', 'protobufjs/src/index-minimal.js', 'protobufjs/dist/other/protobuf.js',
    '@mixmark-io/domino/lib/HTMLParser.js', '@mixmark-io/domino/lib/EntityParser.js',
    'zod/src/index.js', 'gaxios/build/esm/src/index.js',
    'gaxios/build/cjs/src/index.js', 'fast-uri/index.js',
    '@img/sharp-win32-x64/lib/libvips-42.dll',
    '@deepseek-ai/libreoffice-kit-win32-x64/bin/libreoffice-kit.exe',
    '@deepseek-ai/libreoffice-kit-win32-x64/sources/core-source.json',
    '@deepseek-ai/libreoffice-kit-win32-x64/licenses/MPL-2.0.txt',
  ]
  try {
    const runtime = runtimeFixture(source)
    const modules = join(source, 'node_modules')
    for (const path of [...removed, ...retained]) {
      mkdirSync(join(modules, path, '..'), { recursive: true })
      writeFileSync(join(modules, path), `payload:${path}`)
    }
    cpSync(modules, join(output, 'node_modules'), {
      recursive: true, dereference: true,
      filter: path => desktopRuntimeFileExclusion(relative(modules, path), windows, 'win32-x64') === undefined,
    })
    for (const path of removed) expect(existsSync(join(output, 'node_modules', path)), path).toBe(false)
    for (const path of retained) expect(readFileSync(join(output, 'node_modules', path), 'utf8'), path).toBe(`payload:${path}`)
    const sealed = writeDesktopRuntime(output, runtime.release, runtime.sharedPackages.map(entry => entry.name))
    expect(await verifyDesktopRuntime(output, runtime.release.version)).toEqual(sealed)
    expect(readFileSync(join(modules, removed[0]!), 'utf8')).toBe(`payload:${removed[0]}`)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

it('applies package-specific rules inside scoped and nested dependency containers', () => {
  expect(desktopRuntimeFileExclusion('outer/node_modules/@mixmark-io/domino/test/data.html', windows, 'win32-x64')).toBeDefined()
  expect(desktopRuntimeFileExclusion('outer\\node_modules\\node-pty\\prebuilds\\win32-arm64\\conpty.node', windows, 'win32-x64')).toBeDefined()
  expect(desktopRuntimeFileExclusion('outer/node_modules/unrelated/test/data.html', windows, 'win32-x64')).toBeUndefined()
  expect(desktopRuntimeFileExclusion('outer/fs-ext/build/Release/fs_ext.lib', windows, 'win32-x64')).toBeUndefined()
  expect(desktopRuntimeFileExclusion('@deepseek-ai/dsh-host/node_modules/koffi/doc/index.md', windows, 'win32-x64'))
    .toBe('third-party Markdown documentation')
  expect(desktopRuntimeFileExclusion('outer/node_modules/@deepseek-ai/dsh-skill-office/assets/office-docx/SKILL.md', windows, 'win32-x64'))
    .toBeUndefined()
  expect(desktopRuntimeFileExclusion('@deepseek-ai/dsh-host/node_modules/openai/src/index.ts', windows, 'win32-x64'))
    .toBe('third-party TypeScript source')
})

it('retains native prebuilds for the selected macOS architecture', () => {
  const mac = { platform: 'darwin' as const, arch: 'arm64' }
  expect(desktopRuntimeFileExclusion('node-pty/prebuilds/darwin-arm64/pty.node', mac, 'darwin-arm64')).toBeUndefined()
  expect(desktopRuntimeFileExclusion('node-pty/prebuilds/darwin-x64/pty.node', mac, 'darwin-arm64')).toBeDefined()
  expect(desktopRuntimeFileExclusion('node-pty/prebuilds/win32-x64/conpty.node', mac, 'darwin-arm64')).toBeDefined()
})

it.each(['darwin', 'linux'] as const)('omits Windows console binaries from %s while retaining Windows payloads', (platform) => {
  for (const entry of [
    'third_party/conpty',
    'third_party/conpty/1.25.260303002/win10-arm64/OpenConsole.exe',
    'third_party/conpty/1.25.260303002/win10-x64/conpty.dll',
  ]) {
    const path = `outer/node_modules/node-pty/${entry}`
    expect(desktopRuntimeFileExclusion(path, { platform, arch: 'arm64' }, `${platform}-arm64`)).toBeDefined()
    expect(desktopRuntimeFileExclusion(path, windows, 'win32-x64')).toBeUndefined()
  }
  expect(desktopRuntimeFileExclusion('node-pty/LICENSE', { platform, arch: 'arm64' }, `${platform}-arm64`)).toBeUndefined()
  expect(desktopRuntimeFileExclusion('node-pty/third_party/other/runtime', { platform, arch: 'arm64' }, `${platform}-arm64`)).toBeUndefined()
})

it.each([
  ['linux', 'x64', 'linux-x64'],
  ['linux', 'arm64', 'wasm'],
  ['freebsd', 'x64', 'wasm'],
] as const)('retains only the selected Office engine for %s/%s', (platform, arch, engine) => {
  for (const candidate of ['linux-x64', 'darwin-arm64', 'wasm']) {
    const omitted = desktopRuntimeFileExclusion(
      `@deepseek-ai/libreoffice-kit-${candidate}/prebuilds.json`, { platform, arch }, engine,
    )
    expect(omitted === undefined).toBe(candidate === engine)
  }
})
