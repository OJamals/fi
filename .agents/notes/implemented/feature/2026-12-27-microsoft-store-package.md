# Agent Note: Microsoft Store package for fi Desktop

Status: implemented

## Problem

The Windows installer on GitHub is unsigned, so Windows warns before opening it. A signing certificate needs yearly payment and identity checks. The Microsoft Store signs MSIX and AppX packages without charge, but a packaged application runs under rules that the installer build does not meet.

## Decision

The Store package is a third output of the [Windows packaging command](../../../../apps/desktop/scripts/package-target.ts), beside the signed and unsigned installers. It has its own electron-builder run, output directory and workflow artifact. A combined run would write the updater feed into the shared application directory, and the package would then contain an updater that the Store does not permit.

[Runtime behavior](../../../../apps/desktop/src/windows-store.ts) follows Electron's `process.windowsStore`, which reports the installed package rather than the build that produced it. The updater, Chrome connector and protocol registration are off. Each writes a location that Windows makes read-only or private to the package.

Conversations and settings use `%USERPROFILE%\.fi-store`. Windows redirects new `AppData` files to a package directory. Other programs cannot see that path, and its package permissions match a [documented read failure](../../../../packages/sandbox/sandbox-windows-acl/README.md#known-limitations-and-deferred-work) of confined commands. Browser storage stays in redirected `AppData` so that Windows removes it on uninstall. This keeps the [uninstall decision](2026-09-08-desktop-uninstall-preserve-dsh-home.md) for the installer: caches go and conversations remain.

## Alternatives considered

**Share the installer's data directory.** Windows edits existing `AppData` files in place and redirects new ones. One conversation history would be split between both places.

**Request `unvirtualizedResources`.** It would let agent commands change `AppData` and the user registry normally. Microsoft documents it for specific partner applications and reviews each request, so the package does not depend on it.

**Submit the installer to the Store.** Microsoft requires the publisher to sign EXE and MSI submissions, which leaves the certificate cost in place.

## Consequences

Commands that an agent runs in the Store version can install per-user tools that only fi sees. Users who need the Chrome connector or shared per-user tools keep the GitHub installer. The [installation check](../../../../apps/desktop/scripts/smoke-windows-store.ps1) must pass on Windows before a submission, because macOS cannot run the package.
