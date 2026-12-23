# Agent Note: Include package indexes in Markdown link discovery

Status: implemented

## Problem

In `verify-md-links`, nested group and package globs cannot match `packages/README.md`. A broken link in that index escapes validation unless the check includes it.

## Decision

[`verify-md-links`](../../../../scripts/verify-md-links.ts) includes `packages/*.md` in its existing source discovery. The command and its tests share that discovery function. Symlink deduplication and frozen Agent Note exclusion remain owned by [`repo-files`](../../../../scripts/repo-files.ts).

## Alternatives considered

**Repair individual links only.** This leaves the source-discovery omission in place, so a later broken index link can pass the same check.

**Add a separate package-inventory checker.** Index completeness is a different requirement from link validity. It needs to support the current table formats and link targets; it does not replace checking links in every discovered source.

## Consequences

Broken relative links in the package index fail the existing documentation command. Discovery tests exercise those failures, preserve package-instruction and nested-document coverage, and exclude frozen notes. This check validates links; it does not require indexes to enumerate every package or define the source sets of other documentation checks.
