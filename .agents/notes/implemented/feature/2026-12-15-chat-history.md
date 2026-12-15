# Agent Note: Revisiting and removing chats

Status: implemented

English | [中文](2026-12-15-chat-history.zh.md)

## Problem

A user may need to retry an earlier instruction after a command fails. Later turns can depend on both the messages and the files that followed that instruction. Another client can still be reading the original transcript. Archive also leaves a chat discoverable and restorable.

## Decision

Sending from an earlier input creates a separate Session. The Host retains the preceding events, drops queued work and admits one fresh message with the original attachments. The sender can review and opt into restoring a continuous interval of private Git snapshots. Only paths whose current contents and modes match the reviewed end state qualify.

Deletion records the Session id in Workspace state. The Session Controller excludes it from the query service and tells connected clients to remove it. The original log stays available to the storage owner. A fork owns its copied events independently.

## Alternatives considered

Truncating a log would invalidate event references and active readers. Resetting a branch could discard unrelated local changes and move the user’s Git references. Making deletion another archive filter would leave unwanted chats in search and allow them to reappear.

## Consequences

A retry preserves both histories. The new chat shares the working directory, so file restoration affects everyone using that checkout. Only live, verifiable Git snapshots can restore files. Deletion prevents application access to the chat while retaining the local log and any copies already inherited by other chats.
