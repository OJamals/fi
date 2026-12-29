---
kind: upgrade-guide
description: "Desktop no longer stores chats and settings in an FI_HOME that is exported only from shell startup files."
---

# Keep using a Desktop home set in shell startup files

## Change

On macOS and Linux, Desktop reads the variables that shell startup files such as `~/.zshrc` export. In fi 1.0.7 an `FI_HOME` found there redirected the background Host, which stores chats, settings, and credentials, while Desktop kept its plugin profile in its own home, `<Electron userData>/harness`. On macOS that is `~/Library/Application Support/fi/harness`.

Desktop and its Host now both use the home that Desktop resolved at launch. This affects you if a startup file exports `FI_HOME` and you open Desktop from the Dock, Finder, or a Linux application menu. After upgrading, chats, settings, and sign-ins from that `FI_HOME` do not appear in Desktop. Nothing is moved or deleted. Windows and `fi-cli` are unaffected.

## Migration

1. To keep using the `FI_HOME` directory, set the variable where Desktop starts instead of in a startup file. On macOS, quit Desktop and run the following command, which lasts until you log out:

```sh
launchctl setenv FI_HOME "/absolute/path/to/home"
```

On Linux, set `FI_HOME` in your desktop session's environment, then log out and back in.

2. To use Desktop's own home instead, change nothing and sign in again. The previous data stays in the `FI_HOME` directory.
3. Open Desktop. With step 1, your earlier chats appear in the sidebar. Install your Desktop plugins again, because the plugin profile now also comes from `FI_HOME`.

[Desktop environment](../../../../apps/desktop/README.md) describes which variables startup files can set.
