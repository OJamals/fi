import { desktopUpdateChannel, resolveDesktopAutoUpdateConfig } from './scripts/desktop-auto-update-environment.mjs'
import { createElectronBuilderConfig as createSharedElectronBuilderConfig } from './scripts/electron-builder-config.mjs'
import { createWindowsStoreAppx, packagesWindowsStore } from './scripts/windows-store-package.mjs'
import desktopPackage from './package.json' with { type: 'json' }

/**
 * Create electron-builder configuration for an ordinary release of the fi Desktop application.
 * Delegates target resolution, signing, runtime verification, and packaging structure to the shared
 * factory, then applies fi branding, Linux feed filenames, the production GitHub Releases channel and
 * the Microsoft Store identity.
 * @param {NodeJS.ProcessEnv} env - Packaging environment.
 * @param {NodeJS.Platform} hostPlatform - Build-host platform used when no explicit target is present.
 * @param {string} hostArch - Build-host architecture used when no explicit target is present.
 * @param {string | undefined} preparedRuntime - Prepared runtime directory replacing the default build path.
 * @param {string | undefined} preparedRuntimeVersion - Version the prepared runtime declares.
 * @returns {object} electron-builder configuration.
 */
export function createElectronBuilderConfig(
  env = process.env,
  hostPlatform = process.platform,
  hostArch = process.arch,
  preparedRuntime = undefined,
  preparedRuntimeVersion = undefined,
) {
  const base = createSharedElectronBuilderConfig(env, hostPlatform, hostArch, preparedRuntime, preparedRuntimeVersion)
  const resolvedPlatform = env.DSH_DESKTOP_TARGET_PLATFORM ?? hostPlatform
  const resolvedArch = env.DSH_DESKTOP_TARGET_ARCH ?? hostArch
  const store = packagesWindowsStore(env)
  const unsignedProductionWindows = env.DSH_DESKTOP_UNSIGNED === '1' && resolvedPlatform === 'win32' && !store
    && env.DSH_DESKTOP_AUTO_UPDATE_ENV === 'production'
  const update = env.DSH_DESKTOP_UNSIGNED === '1' && !unsignedProductionWindows
    ? undefined : resolveDesktopAutoUpdateConfig(env, resolvedPlatform, resolvedArch)
  // AppImage expands the arch macro to x86_64. The release feed uses Node's architecture name.
  const artifactName = base.artifactName.replace(/^deepseek-harness-/, 'fi-')
  const version = preparedRuntimeVersion ?? base.extraMetadata.version ?? desktopPackage.version
  return {
    ...base,
    productName: 'fi',
    executableName: 'fi',
    protocols: base.protocols.map(protocol => ({ ...protocol, name: 'fi' })),
    extraMetadata: {
      ...base.extraMetadata,
      name: 'fi',
      // Windows shows this manifest text to users.
      ...store ? { description: 'A coding app that works with your AI subscriptions' } : {},
      // Antigravity's Google OAuth client is never a repository literal (see
      // @fi/llm-antigravity's README): when the packaging environment supplies
      // it, it rides into the packaged manifest here instead, and main.ts
      // reads it back to seed the Host process environment. Unset at build,
      // the packaged app behaves exactly like the source CLI: signed out
      // until the person running it configures the two refs themselves.
      ...env.ANTIGRAVITY_OAUTH_CLIENT_ID === undefined
        ? {}
        : { dshAntigravityOAuthClientId: env.ANTIGRAVITY_OAUTH_CLIENT_ID },
      ...env.ANTIGRAVITY_OAUTH_CLIENT_SECRET === undefined
        ? {}
        : { dshAntigravityOAuthClientSecret: env.ANTIGRAVITY_OAUTH_CLIENT_SECRET },
    },
    artifactName: resolvedPlatform === 'linux' ? artifactName.replace('${arch}', resolvedArch) : artifactName,
    ...update?.publish?.provider === 'github'
      ? { publish: [{ ...update.publish, channel: desktopUpdateChannel(version) }] }
      : {},
    ...store ? { appx: createWindowsStoreAppx(version) } : {},
  }
}

export default createElectronBuilderConfig()
