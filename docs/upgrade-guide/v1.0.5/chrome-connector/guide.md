---
kind: upgrade-guide
description: "fi for Chrome replaces side panel chat with an automatically connected Desktop extension."
---

# Connect Chrome to fi Desktop

## Change

The Chrome extension no longer displays chats, runs temporary models or accepts prompts. Ask in Desktop and manage tab access from Chrome’s toolbar. Existing Desktop chats stay in Desktop. The updated extension connects automatically while Desktop runs.

## Migration

1. Save any unsent drafts before updating. Update Desktop, remove the old extension at `chrome://extensions` and load the new bundled `fi-tabs` folder with **Load unpacked**. The connector has a fixed extension ID.
2. Keep Desktop running. Open **fi for Chrome** in the toolbar and check for **Connected**.
3. On an ordinary web page, choose **Assign this tab**. Confirm the blue **fi** group appears and ask Desktop to summarize the assigned tab. Choose **Release** to end access without closing the tab.
