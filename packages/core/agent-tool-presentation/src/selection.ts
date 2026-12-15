/** Task terms used to select tool instructions for one PTC request. */

/** Tool used by adaptive PTC programs to look up deferred schemas. */
export const discovery = 'describe_tool'
const inspect = ['read', 'glob', 'grep']
const modify = [...inspect, 'edit', 'write', 'apply_patch', 'bash', 'pwsh']
const web = ['web_search', 'web_fetch']
const groups: readonly [RegExp, readonly string[]][] = [
  [/\b(?:fix|debug|refactor|implement|edit|patch|modify|update|build|tests?|install)\b|修复|调试|实现|修改|测试/iu, modify],
  [/\b(?:terminal|shell|command|git|run|npm|pnpm|pytest|cargo|makefile)\b|终端|执行/iu, modify],
  [/\b(?:plugins?|cordis|presets?|extensions?)\b|插件|预设/iu, ['cordis_inspect_list', 'cordis_inspect_query', 'plugin_manager']],
  [/\b(?:screen|screenshot|desktop|click|browser)\b|屏幕|截图|点击|浏览器/iu, ['cua', 'read_image']],
  [/\b(?:delegate|subagents?|parallel)\b|子代理|并行/iu, ['subagent', 'subagent_fork', 'list_agents']],
  [/\bworkflows?\b|工作流/iu, ['workflow']],
  [/\bgoals?\b|目标/iu, ['create_goal', 'get_goal', 'update_goal']],
  [/\b(?:jobs?|background)\b|后台/iu, ['job_list', 'job_output', 'job_kill']],
  [/\b(?:images?|illustration|photo)\b|图片|插图/iu, ['image_gen', 'read_image']],
  [/\b(?:plan|tasks?|checklist)\b|计划|任务/iu, ['todo_write', 'ask_user_question', 'exit_plan_mode']],
  [/\b(?:deliver|presentation|pdf|spreadsheet|document|slides)\b|交付|文档|表格/iu, ['present', 'write', 'read']],
]

const noTools = /\b(?:no tools?|without (?:using )?(?:any )?tools|do(?:n't| not) use (?:any )?tools)\b|(?:不要|不用|禁止)使用工具/iu
const local = /\b(?:codebase|repo|repository|projects?|files?|directory|directories|folders?|workspace|locally)\b|代码库|项目|文件|本地/iu
const file = /(?:^|[\s/'"`])(?:\.{0,2}\/|[\w.-]+\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|cpp|css|html|json|ya?ml|toml|sh|md)\b)/iu
const online = /https?:\/\/|\b(?:online|research|browse|url|internet|web(?! (?:app|server|client)\b))\b|网页|联网|搜索引擎|调研/iu
const searchTerms = /\b(?:search|sources|latest)\b|搜索/iu
const offline = /\b(?:offline|no web|without (?:the )?(?:web|internet)|do(?:n't| not) search)\b|离线|不要联网/iu

/**
 * Select SDK documentation without changing the scope's permissions.
 * @param request - the active human task.
 * @param project - whether the working directory contains a project marker.
 * @param names - current visible bindings, including plugin tools.
 * @returns SDK binding names to document in full.
 */
export function selectBindings(request: string, project: boolean, names: readonly string[]): Set<string> {
  const selected = new Set([discovery, 'skill'])
  if (noTools.test(request) || /^(?:hello|hi|thanks?|thank you|你好|谢谢)[.!。！]*$/iu.test(request)) return selected
  const workspace = local.test(request) || file.test(request)
  const coding = workspace || /\b(?:code|function|script|program|class|algorithm|sql)\b|代码|函数|脚本/iu.test(request)
  const writing = /\b(?:write|draft|compose|rewrite)\b|撰写|写/iu.test(request)
  const search = searchTerms.test(request)
  const add = (tools: readonly string[]) => { for (const name of tools) selected.add(name) }
  if (writing && coding) add(modify)
  else if (coding || (project && !writing) || /\b(?:inspect|review|read|trace)\b|检查|审查/iu.test(request)) add(inspect)
  for (const [pattern, tools] of groups) {
    if (pattern.test(request)) add(tools)
  }
  const visible = new Set(names)
  for (const [name] of request.matchAll(/[\p{L}\p{N}_-]+/gu)) {
    if (name === 'write' && !coding && !request.includes('tools.write') && request !== 'write') continue
    if (visible.has(name)) selected.add(name)
  }
  if (offline.test(request)) {
    for (const name of web) selected.delete(name)
  } else if (online.test(request) || (search && !coding)) add(web)
  return selected
}
