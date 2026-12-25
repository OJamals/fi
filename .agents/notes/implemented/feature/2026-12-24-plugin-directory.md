# Agent Note: Plugin directory

Status: implemented

## Problem

The Plugins page listed eleven starter plugins without images, popularity or contents. A person had to install a plugin before learning which skills, prompts, MCP servers and hooks it contained. fi packages could only be installed by typing an exact npm name.

## Decision

The [compatibility service](../../../../packages/extensions/plugin-compat/README.md) reads three catalogs on the Host. Anthropic publishes all-time install counts, and npm publishes monthly downloads, so those two lists are ordered by use. OpenAI publishes no counts. Its list keeps the publisher's order, and the page says so instead of calling the entries popular.

The browser sends only a publisher and an entry name. The Host resolves the download from its own copy of the catalog. A plugin outside the publisher's repository is accepted only from GitHub and only at a full commit, because a branch can move between review and installation. Images pass through the Host as data URLs, which keeps the person's browser from contacting each publisher.

Opening an entry downloads a temporary copy, scans it with the [existing scanner](2026-09-25-local-plugin-compatibility-scan.md) and deletes it. Installation downloads again and compares the scan fingerprint with the reviewed copy. Commands and agents have their own digest, which the comparison includes. Adding them to the scan fingerprint would have invalidated every plugin that was already installed.

fi packages run code during installation. Their entries therefore open the existing npm installation dialog, which owns package inspection and build approval.

The Plugins page opens on the directory, because a person who opens it without a plugin in mind needs to see what is available. Everything already on the profile is one selection away in **Installed**: imported Claude and Codex plugins, bundles, connections and built-in plugin settings. Keeping imported plugins in a separate directory tab would have given the page two lists called Installed.

## Alternatives considered

**Third-party plugin directories** offer rankings for Codex. They measure stars or their own traffic rather than installs, and would add an untrusted source between the publisher and the installation.

**Keeping the preview for installation** avoids a second download. It leaves downloaded files on disk for every plugin a person opens, and needs a cleanup rule for abandoned previews.

## Consequences

Opening the Plugins page reads the Claude catalog, so it needs network access to GitHub. The Codex and fi lists are read when selected, from GitHub and npm. A failed read shows the previous copy or the starter list with a notice. Which entries can be installed depends on the scanner. [Partial plugin imports](2026-12-24-partial-plugin-imports.md) records what it accepts and replaces the all-or-nothing rule the directory first shipped with.
