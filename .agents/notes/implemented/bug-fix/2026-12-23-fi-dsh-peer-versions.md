# Agent Note: Check DSH plugin peers against the merged API release

Status: implemented

## Problem

fi assigns its product version to all bundled DSH packages. A plugin that supports the merged DSH release can therefore fail a bounded peer range. An open minimum can also admit a plugin that needs APIs fi has yet to merge.

## Decision

[App boot](../../../../packages/boot/app-boot/src/plugin-compatibility.ts) keeps the DSH release independent of fi releases. A plugin must support one version across its full set of DSH peers. A range that excludes the merged release can target fi with an explicit minimum in fi’s major version. Version exemptions remain specific to the actual fi build and plugin version.

## Alternatives considered

**Install a separate copy of DSH for each plugin.** A second copy can separate plugins from the host’s service instances. The [runtime resolution rules](../architecture/2026-09-18-profile-plugin-host-runtime-instances.md) already let plugins share the host’s packages.

**Accept any 0.x range.** A plugin requiring a newer API could run its initialization code before discovering a missing export.

## Consequences

A fi release can ship without changing DSH compatibility. Each DSH sync must review the recorded release against the merged upstream tag and exercise a compatible plugin through installation and restart. A peer match alone cannot verify every API a plugin uses.
