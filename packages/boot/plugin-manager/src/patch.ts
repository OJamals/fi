/** Comment-preserving profile plugin enablement edits. */
import { readFile } from 'node:fs/promises'
import { isMap, isSeq, parseDocument } from 'yaml'
import { loadOptionalPatches } from '@deepseek-ai/dsh-app-boot'
import { writeFileAtomic } from '@deepseek-ai/dsh-atomic-write'

/** The profile plugin that owns one MCP connection. */
export const MCP_CLIENT = '@deepseek-ai/dsh-mcp-client'

function profileDocument(filename: string, text: string) {
  const document = parseDocument(text, {
    customTags: [{ tag: 'tag:yaml.org,2002:js', resolve: (value: string) => value }],
  })
  const error = document.errors[0]
  if (error !== undefined) throw error
  if (!isSeq(document.contents)) throw new Error('Profile patch must be a YAML sequence')
  loadOptionalPatches('dsh', filename)
  return { document, items: document.contents.items }
}

/**
 * Remove a direct MCP insertion and only its own overrides. Other entries keep their YAML nodes.
 * @param filename - Locked profile patch file.
 * @param text - Contents reviewed under the profile lock.
 * @param id - Unique profile entry id.
 * @returns Fulfillment after the profile is saved.
 */
export async function removeMcpInsertion(filename: string, text: string, id: string): Promise<void> {
  const { document, items } = profileDocument(filename, text)
  let removed = false
  for (let i = items.length - 1; i >= 0; i--) {
    const patch = items[i]
    if (!isMap(patch)) continue
    const insert = patch.get('insert')
    if (isSeq(insert)) {
      const index = insert.items.findIndex((row, j) => isMap(row)
        && document.getIn([i, 'insert', j, 'id']) === id && document.getIn([i, 'insert', j, 'name']) === MCP_CLIENT)
      if (index < 0) continue
      if (removed) throw new Error('Ambiguous MCP server')
      removed = true
      insert.delete(index)
      if (!insert.items.length) document.delete(i)
    } else if (!patch.has('insert') && document.getIn([i, 'id']) === id
      && (!patch.has('name') || document.getIn([i, 'name']) === MCP_CLIENT)) {
      document.delete(i)
    }
  }
  if (!removed) throw new Error('Missing profile MCP insertion')
  await writeFileAtomic(filename, String(document), { mode: 0o600 })
}

/** Replace the last matching override or append one after existing insertions.
 * @param filename Current profile patch file.
 * @param id Unique composition entry id.
 * @param name Module name used to match name-qualified overrides.
 * @param enabled Desired entry enablement.
 * @returns Whether the file changed.
 */
export async function writePluginEnabled(filename: string, id: string, name: string, enabled: boolean): Promise<boolean> {
  let text: string
  try {
    text = await readFile(filename, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
    text = '[]\n'
  }
  const { document, items } = profileDocument(filename, text)
  const target = items.findLast((item, index) => {
    if (!isMap(item) || document.getIn([index, 'id']) !== id || item.has('insert')) return false
    const expectedName = document.getIn([index, 'name'])
    return !expectedName || expectedName === name
  })
  if (isMap(target)) {
    if (document.getIn([items.indexOf(target), 'disabled']) === !enabled) return false
    document.setIn([items.indexOf(target), 'disabled'], !enabled)
  } else {
    document.add({ id, disabled: !enabled })
  }
  await writeFileAtomic(filename, String(document), { mode: 0o600 })
  return true
}
