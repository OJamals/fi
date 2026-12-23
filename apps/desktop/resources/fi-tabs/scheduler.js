/**
 * Order commands per tab. A command without a tab waits for all preceding work and blocks subsequent work.
 * @param ready Startup cleanup before the first operation.
 * @returns Enqueue a task with an optional tab ID.
 */
export function tabQueue(ready) {
  let exclusive = ready
  const tabs = new Map()
  return (task, tabId) => {
    if (tabId === undefined) {
      const pending = Promise.all([exclusive, ...tabs.values()]).then(task)
      exclusive = pending.then(() => undefined, () => undefined)
      tabs.clear()
      return pending
    }
    const pending = (tabs.get(tabId) ?? exclusive).then(task)
    const settle = () => {
      if (tabs.get(tabId) === tail) tabs.delete(tabId)
    }
    const tail = pending.then(settle, settle)
    tabs.set(tabId, tail)
    return pending
  }
}

// A refresh can revoke a tab inside a page command. Serialize the resulting group and storage writes
// independently of the page queues so a revocation cannot wait on its own command.
let removal = Promise.resolve()
/**
 * Complete one removal and its stored assignment update before the next.
 * @param task Unmark the released tab and persist the remaining assignments.
 * @returns The task's completion or failure.
 */
export function modifyGroup(task) {
  const pending = removal.then(task)
  removal = pending.catch(() => undefined)
  return pending
}
