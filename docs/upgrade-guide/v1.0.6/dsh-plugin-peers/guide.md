---
kind: upgrade-guide
description: "fi can now refuse a plugin whose minimum DSH version exceeds the API release bundled with fi."
---

# DSH plugins must support the bundled API release

## Change

fi 1.0.6 compared DSH peer ranges with its product version. That rejected compatible plugins with an upper bound such as `<0.3` and accepted open minimums such as `>=0.3` even when the required DSH APIs were missing. Installation and startup now check the [bundled DSH release](../../../../packages/boot/app-boot/README.md#profiles). Plugins targeting fi directly can still declare fi’s version. All DSH peers must agree on one release.

## Migration

1. If fi refuses a plugin, check its `package.json` entries under `peerDependencies` for `@deepseek-ai/dsh` and `@deepseek-ai/dsh-*`. Select a plugin release that supports the bundled DSH version.
2. If you maintain the plugin, test it against the bundled API before changing those ranges. For example, `>=0.2.0-0 <0.3.0-0` includes the 0.2.0 release candidates. Keep a higher minimum if the plugin requires newer APIs.
3. Install the compatible release in **Plugins**, restart fi and confirm that the plugin stays enabled and its tools or views open.
