/** Task-specific PTC declarations for the Web and Desktop presets. */
import { describe, expect, it } from 'vitest'
import { selectBindings } from '../src/selection.ts'

describe('task-specific SDK declarations', () => {
  const tools = ['read', 'write', 'grep', 'web_search', 'web_fetch', 'bash', 'custom_lookup']
  const select = (request: string, project = false) => selectBindings(request, project, tools)

  it.each(['Write a haiku', 'write a thank-you note', '写一首诗', 'Thank you!', 'No tools. Explain git.', '不要使用工具，解释代码'])(
    'keeps a conversational request small in a repository: %s', (request) => {
      expect(select(request, true)).toEqual(new Set(['describe_tool', 'skill']))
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

  it('recognizes file creation, explicit tool calls and complete plugin names', () => {
    expect(select('Write README.md').has('write')).toBe(true)
    expect(select('写一个函数').has('apply_patch')).toBe(true)
    expect(select('Use tools.write').has('write')).toBe(true)
    expect(select('Call custom_lookup').has('custom_lookup')).toBe(true)
    expect(select('Call custom_lookup_again').has('custom_lookup')).toBe(false)
    expect(selectBindings('Call custom_lookup', false, [])).not.toContain('custom_lookup')
  })
})
