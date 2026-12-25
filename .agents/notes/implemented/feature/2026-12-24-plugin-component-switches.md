# Agent Note: Switches for single plugin components

Status: implemented

## Problem

A person could turn a fi plugin's rows on or off, but a row often registers several tools, skills or commands. Turning off one unwanted tool meant losing the others.

## Decision

The tool, skill and command registries record which plugin context owns each entry, and accept rules that withhold entries by name and owner. Agent Teams and Automation tasks add their tools through each agent's context, which does not identify the plugin, so `ctx.tools.register` also accepts the owner. The [plugin manager](../../../../packages/boot/plugin-manager/README.md) finds the Loader entry that owns a context, lists its components for the Plugins page and withholds the ones a person turned off.

Enforcement is in the registries. A withheld tool is missing from the model's declarations and also refuses to execute. A saved agent restriction may still name it, so turning off a tool cannot stop a session from starting.

Choices are saved by entry, kind and name in the plugin manager's own configuration, in the profile's patch. That field is volatile, so a change reaches running sessions without restarting a plugin.

## Alternatives considered

**A deny list on every agent** reuses `ctx.tools.restrict`, but it covers tools only, identifies them by name alone and must be applied to each agent as it starts.

**Filtering in the page or in prompts** leaves the tool callable.

**Registering through a scope the plugin creates** would also identify the owner. It changes when the tools of a disposed agent are removed, and needs an extra package dependency in each plugin.

**A separate settings file** would need its own locking and validation. The profile patch already has both and is where the other plugin switches are saved.

## Consequences

Tools added to each session are listed only while a session runs. A switched-off one stays listed so it can be switched on again. Components that an agent preset mounts are not listed, because they belong to the preset and not to a profile row. A third-party plugin that registers through an agent's context without naming itself is not listed. A profile without the plugin manager does not apply the saved choices. A choice for a component that later disappears stays in the profile without effect.
