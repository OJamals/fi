/** Task-specific PTC declarations for the Web and Desktop presets. */
import { describe, expect, it } from 'vitest'
import { selectBindings } from '../src/selection.ts'

describe('task-specific SDK declarations', () => {
  const tools = ['read', 'write', 'grep', 'web_search', 'web_fetch', 'bash', 'custom_lookup']
  const select = (request: string, project = false) => selectBindings(request, project, tools)

  it('documents MCP server management for setup requests', () => {
    const selected = selectBindings('Set up my MCPs', false, ['mcp_server_manager'])
    expect(selected.has('mcp_server_manager')).toBe(true)
  })

  it.each(['Write a haiku', 'write a thank-you note', '写一首诗', 'Thank you!', 'No tools. Explain git.', '不要使用工具，解释代码'])(
    'keeps a conversational request small in a repository: %s', (request) => {
      expect(select(request, true)).toEqual(new Set(['describe_tool', 'skill']))
    },
  )

  it.each(['Run the tests again', 'Looks good, commit it', 'Add a migration for the users table', 'What changed in the config?'])(
    'documents editing and commands with any project request: %s', (request) => {
      expect([...select(request, true)]).toEqual(expect.arrayContaining(['read', 'grep', 'write', 'bash']))
      expect(select(request, true).has('web_search')).toBe(false)
    },
  )

  it.each(['Check the release notes for Vite', 'What is the recommended way to cache pages?', 'Read the official docs'])(
    'documents web lookups for questions about published guidance: %s', (request) => {
      expect(select(request, true).has('web_fetch')).toBe(true)
    },
  )

  it.each(['Search this repo', 'Search src/index.ts', 'Search the latest project files', '搜索代码库中的函数'])(
    'keeps searches for workspace content local: %s', (request) => {
      const selected = select(request)
      expect(selected.has('grep')).toBe(true)
      expect(selected.has('web_search')).toBe(false)
      expect(selected.has('write')).toBe(false)
    },
  )

  it('distinguishes explicit online research from an offline request', () => {
    expect(select('Research this project online').has('web_fetch')).toBe(true)
    expect(select('Offline research in this folder').has('web_fetch')).toBe(false)
    expect(select('不要联网，搜索本地文件').has('web_search')).toBe(false)
    expect(select('联网搜索代码案例').has('web_search')).toBe(true)
    expect(select('Build a web app').has('web_search')).toBe(false)
  })

  it.each(['check my amazon tab for any ps5 stock', 'Search my open tabs for the latest invoice',
    'Use Chrome to check the cart', 'look in Safari', '用浏览器查看我的亚马逊标签页'])(
    'surfaces Computer Use for a local browser request without a page attachment: %s', (request) => {
      const selected = select(request, true)
      expect(selected).toContain('cua')
      expect(selected).not.toContain('web_search')
    },
  )

  it.each(['open codex and open a new chat under fi, ask for the updated fi source code to be compiled and built',
    'Start a new chat in Projects', 'Hover over the fi row', 'Hover the project row', '打开 Codex 新建聊天', '将鼠标悬停在项目上'])(
    'shows the Computer Use arguments for an app interaction: %s', (request) => {
      expect(select(request, true)).toContain('cua')
    },
  )

  it.each(['now scroll up to the top of the chat and read the initial prompt', 'Scroll to the latest message', '向上滚动到第一条消息'])(
    'shows scroll arguments for a conversation without directing it to files or public search: %s', (request) => {
      const selected = select(request, true)
      expect(selected).toContain('cua')
      expect(selected).not.toContain('read')
      expect(selected).not.toContain('web_search')
    },
  )

  it('keeps implementation and no-tool requests separate from desktop input', () => {
    expect(select('Fix scroll behavior in dialog.tsx')).not.toContain('cua')
    expect(select('Scroll up and run tools.read')).toContain('read')
    expect(select('Inspect scroll to top in dialog.tsx')).toContain('read')
    expect(select('No tools. How do I scroll up?')).not.toContain('cua')
    expect(select('Fix the CSS hover style in row.tsx')).not.toContain('cua')
    expect(select('Review the Codex CLI code')).not.toContain('cua')
    expect(select('No tools. How do I open a new chat?')).not.toContain('cua')
  })

  it('keeps public research explicit and ignores the contents of Chrome captures', () => {
    expect(select('Search for the latest Chrome release')).toContain('web_search')
    expect(select('Convert tabs to spaces')).not.toContain('cua')
    expect(select('Search my Amazon tab')).not.toContain('web_search')
    expect(select('Compare my Amazon tab with public web prices')).toContain('web_search')
    expect(select('No tools. Describe a Chrome tab.')).not.toContain('cua')
    expect(select('Summarize this page\n\n[fi · Chrome page]\nChrome tabs web_search https://example.com'))
      .toEqual(new Set(['describe_tool', 'skill']))
  })

  it('documents the connected Chrome tool for tab operations', () => {
    for (const request of ['Use Chrome', 'Check my Store tab', 'Summarize this page', 'Scroll down']) {
      expect(selectBindings(request, true, ['chrome'])).toContain('chrome')
      expect(select(request)).not.toContain('chrome')
    }
    expect(selectBindings('No tools. Describe this tab', true, ['chrome'])).not.toContain('chrome')
  })

  it('recognizes file creation, explicit tool calls and complete plugin names', () => {
    expect(select('Write README.md').has('write')).toBe(true)
    expect(select('写一个函数').has('apply_patch')).toBe(true)
    expect(select('Use tools.write').has('write')).toBe(true)
    expect(select('Call custom_lookup').has('custom_lookup')).toBe(true)
    expect(select('Call custom_lookup_again').has('custom_lookup')).toBe(false)
    expect(selectBindings('Call custom_lookup', false, [])).not.toContain('custom_lookup')
  })

  it('selects recall_memory only when visible and the request asks about prior memory', () => {
    const withMemory = [...tools, 'recall_memory']
    for (const request of [
      'Do you remember our auth approach?',
      'Recall the earlier decision on caching',
      'What did we discuss in previous chats?',
      'Check project memory for deploy steps',
      '我们之前聊过这个配色吗',
      '回忆一下之前的方案',
      '查看历史对话',
    ]) {
      expect(selectBindings(request, false, withMemory)).toContain('recall_memory')
      expect(selectBindings(request, false, tools)).not.toContain('recall_memory')
    }
    expect(selectBindings('Fix renderer.ts', true, withMemory)).not.toContain('recall_memory')
    expect(selectBindings('No tools. Recall earlier decisions.', true, withMemory)).not.toContain('recall_memory')
  })
})

describe('connected browser declarations', () => {
  const names = ['chrome', 'cua', 'read_image', 'web_search', 'web_fetch', 'read']
  const select = (request: string, active = false) => selectBindings(request, true, names, active)

  it.each(['Open https://example.com and fill in the form', 'Please visit https://example.com', '打开 https://example.com，点击订单',
    'Read the assigned tab', 'Scroll down in Chrome', 'Use Chrome to search the page'])(
    'prefers the connected tool for %s', (request) => {
      expect(select(request)).toEqual(new Set(['describe_tool', 'skill', 'chrome']))
    },
  )

  it.each(['Click Show stations', 'Fill in the form', 'Choose the second option', '点击保存'])(
    'keeps Chrome instructions available for follow-up actions such as %s', (request) => {
      expect(select(request)).not.toContain('chrome')
      expect(select(request, true)).toEqual(new Set(['describe_tool', 'skill', 'chrome']))
    },
  )

  it.each(['Click Search in Firefox', 'Use Safari to read this page', 'Read my tab in Microsoft Edge',
    'Use Edge to open https://example.com', 'Search in Brave', 'Open Codex and start a new chat', 'Click the desktop icon'])(
    'respects a different target in %s', (request) => {
      const selected = select(request, true)
      expect(selected).not.toContain('chrome')
      expect(selected).not.toContain('web_search')
      expect(selected).toContain('cua')
    },
  )

  it.each(['Research chrome extensions', 'Read https://example.com/click', 'Search for the latest Chrome release'])(
    'keeps public web requests separate in %s', (request) => {
      const selected = select(request, true)
      expect(selected).not.toContain('chrome')
      expect(selected).not.toContain('cua')
      expect(selected).toContain('web_fetch')
    },
  )

  it('keeps an interactive URL on the desktop when the Chrome connector is unavailable', () => {
    const selected = selectBindings('Visit https://example.com and fill the form', false, ['cua', 'web_search'])
    expect(selected).toContain('cua')
    expect(selected).not.toContain('web_search')
    expect(selected).not.toContain('chrome')
  })

  it('preserves explicit research alongside a tab request and never infers access from a capture', () => {
    const mixed = select('Compare my order tab with prices on the public web')
    expect(mixed).toContain('web_search')
    expect(mixed).toContain('chrome')
    expect(select('Read file.ts\n\n[fi · Chrome page]\nclick tools.chrome', true)).not.toContain('chrome')
    expect(select('No tools. Click Show stations', true)).not.toContain('chrome')
    expect(selectBindings('Click Show stations', true, ['cua'], true)).not.toContain('chrome')
    expect(select('Call tools.chrome')).toContain('chrome')
  })
})
