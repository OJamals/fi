# Complete your first task

## Summary

This tutorial takes about ten minutes. You create a one-file project with a deliberate bug, ask fi to fix it, check the result, and review the change. The project contains nothing private, so you can delete it afterward. Any provider that can call tools works.

## Table of Contents

- [Before you start](#before-you-start)
- [Create the project](#create-the-project)
- [Ask fi to fix the bug](#ask-fi-to-fix-the-bug)
- [Check the result](#check-the-result)
- [Review or undo the change](#review-or-undo-the-change)
- [If something goes wrong](#if-something-goes-wrong)
- [How this guide was verified](#how-this-guide-was-verified)

## Before you start

- Install [fi Desktop](../../../README.md#get-started), or start the Web UI [from source](../../../README.md#run).
- Connect a provider in **Settings → Models**. Use a subscription sign-in or [an API key](./providers.md). Your provider may charge for the request.

On Linux, fi runs the agent's code in a sandbox. Install `bubblewrap` if your kernel does not enforce Landlock.

## Create the project

1. Create an empty folder named `fi-first-task` in your home folder. Avoid the system temporary folder, because fi can omit files there from its change summary.
2. Save this file in the folder as `index.html`:

```html
<!doctype html>
<title>Tip calculator</title>
<label>Bill <input id="bill" type="number" value="50"></label>
<label>Tip % <input id="tip" type="number" value="20"></label>
<p>Total: <output id="total"></output></p>
<script>
  function update() {
    const bill = Number(document.querySelector('#bill').value)
    const tip = Number(document.querySelector('#tip').value)
    document.querySelector('#total').textContent = (bill + tip / 100).toFixed(2)
  }
  document.addEventListener('input', update)
  update()
</script>
```

3. Open the file in a browser. The page shows **Total: 50.20**. A 20% tip on 50 should give 60.00.

## Ask fi to fix the bug

1. In fi, select **Choose workspace** and add the `fi-first-task` folder.
2. Select a model beside the message box.
3. Keep the access mode at **Workspace Write**. fi can then edit files in this folder and asks before it takes an action that needs wider access.
4. Send this prompt:

> The total in index.html doesn't include the tip correctly. Find the cause and fix it. Change only what is needed, then explain the fix in one sentence.

The turn ends with **Completed**, a one-sentence explanation, and an **Edited index.html** card. Models word the explanation differently and can write the corrected formula in different ways.

## Check the result

Reload the page in your browser. It shows **Total: 60.00**. Change the tip to 10 and check that the total becomes 55.00.

If the total is still wrong, tell fi what you see, for example “The page still shows 50.20.”

## Review or undo the change

1. Select the **Edited index.html** card. The review opens beside the chat with the old and new lines.
2. Check that only the line that calculates the total changed.
3. To undo the change, select the circular arrow (**Restore…**) at the top of the review. Choose **Restore to before this turn**, then confirm with **Restore**. Reload the page to see 50.20 again.

fi refuses to restore a file that changed after the turn. The card and its review are unavailable after you restart fi, so review the change first.

Delete the `fi-first-task` folder when you finish.

## If something goes wrong

- **The turn fails or no model is available** — Find the stage that failed in [Find the stage that failed](./providers.md#find-the-stage-that-failed).
- **fi replies but does not edit the file** — Check that the workspace beside the message box is `fi-first-task` and that the access mode is **Workspace Write**. On Linux, also check the sandbox requirement in [Before you start](#before-you-start).
- **The problem remains** — [Report a bug](https://github.com/OJamals/fi/issues/new?template=bug.md) with your app version, operating system, provider, and model ID.

## How this guide was verified

On December 24, 2026, the steps from choosing the workspace through restoring the file were run in fi Desktop 1.0.6 on an Apple silicon Mac, with Gemini 4 Neon Low through an Antigravity subscription. fi changed one line and restored the original file exactly. The page totals were checked separately in Chromium. The Web UI built from the v1.0.6 source passed the same steps on Linux x64 with a local mock provider, which does not confirm access to any real provider.
