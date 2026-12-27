---
kind: upgrade-guide
description: "An Antigravity request that Google refuses until the account is verified now fails with fi-antigravity/verification-required instead of fi-antigravity/upstream."
---

# Handle `fi-antigravity/verification-required` for unverified Google accounts

## Change

In fi 1.0.6, every HTTP 403 from Antigravity failed with the code `fi-antigravity/upstream` and the message `Antigravity upstream answered 403`.

fi now reports `fi-antigravity/verification-required` when Google answers 403 with the reason `VALIDATION_REQUIRED`, and the message lists the steps that verify the account. The HTTP status is still 403, and fi still does not retry the request. Every other 403 keeps the earlier code and message. The code appears in `turn/end` and `assistant/attempt` Session events, which SDK clients also receive, and in headless output.

This affects scripts and SDK clients that compare failure codes from the `antigravity` provider.

## Migration

1. Where a script or client treats `fi-antigravity/upstream` with status 403 as an account problem, also accept `fi-antigravity/verification-required`. Sessions recorded by earlier releases keep their original code.
2. If a chat fails with the new code, open the Google Antigravity app with the same account and complete the verification. Then open Settings → Models in fi and select **Sign in again** for Antigravity.
3. To confirm the change, send a message with an Antigravity model. The turn completes once Google accepts the account.
