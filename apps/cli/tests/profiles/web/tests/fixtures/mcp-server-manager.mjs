/** Drive the shipped agent tool and a loopback MCP server without invoking a model. */
export const inject = ['agents', 'agentPresets', 'tools']

export function apply(ctx, { url }) {
  const run = message => {
    if (message !== 'exercise') return
    void exercise().then(result => process.send({ result }), error => process.send({ error: String(error.stack ?? error) }))
  }
  ctx.effect(() => {
    process.on('message', run)
    return () => process.off('message', run)
  })

  async function exercise() {
    const handles = []
    const approvals = []
    const signal = new AbortController().signal
    let calls = 0
    let turn
    const disposeApproval = ctx.on('approval/request', (request, next) => {
      if (request.toolName !== 'mcp_server_manager') return next()
      const answer = approvals.length === 0 ? 'rejected' : 'allowed-once'
      approvals.push(answer)
      return Promise.resolve(answer)
    }, { prepend: true })
    const make = async sessionId => {
      const handle = await ctx.agents.create({ sessionId, cwd: process.cwd(),
        setup: async scope => {
          await ctx.agentPresets.mount(scope, 'ptc')
          scope.tools.presentAs('native')
        } })
      handles.push(handle)
      return handle.agent
    }
    const invoke = (agent, name, args) => ctx.tools.execute({ name, arguments: args, agent,
      callId: `call-${++calls}`, signal })
    const must = result => {
      if (result.isError) throw new Error(JSON.stringify(result.content))
      return result.value
    }
    const loader = 'mcp__demo__load_tools'
    const hasLoader = agent => ctx.tools.schemas(agent).some(tool => tool.name === loader)
    try {
      const first = await make('first')
      first.session.append('turn/start', { turn: 1 })
      turn = first.session
      const manage = args => invoke(first, 'mcp_server_manager', args)
      const read = async (args = { action: 'list' }) => must(await manage(args))
      const empty = await read()
      const add = { action: 'add_http', revision: empty.revision, serverName: 'demo', url }
      const denied = (await manage(add)).isError
      const afterDenied = await read()
      const saved = await read(add)
      const enable = { action: 'enable', revision: empty.revision, serverName: 'demo' }
      const stale = (await manage(enable)).isError
      const enabled = await read({ ...enable, revision: saved.revision })
      const second = await make('second')
      must(await invoke(second, loader, { tools: ['ping'] }))
      const ping = await invoke(second, 'mcp__demo__ping', {})
      if (ping.isError || !JSON.stringify(ping.content).includes('pong')) throw new Error(JSON.stringify(ping.content))
      const afterRemove = await read({ action: 'remove', revision: enabled.revision, serverName: 'demo' })
      const third = await make('third')
      return { empty, afterDenied, saved, denied, stale, oldHasLoader: hasLoader(first),
        afterRemove, removedHasLoader: hasLoader(third), approvals }
    } finally {
      disposeApproval()
      turn?.append('turn/end', { turn: 1, reason: { kind: 'completed' } })
      await Promise.all(handles.map(handle => handle.dispose()))
    }
  }
}
