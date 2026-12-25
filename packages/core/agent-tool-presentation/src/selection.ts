/** Task terms used to select tool instructions for one PTC request. */

/** Tool used by adaptive PTC programs to look up deferred schemas. */
export const discovery = 'describe_tool'
/** Tool used by adaptive PTC programs to pull project memory on demand. */
export const recallMemoryTool = 'recall_memory'
const inspect = ['read', 'glob', 'grep']
const modify = [...inspect, 'edit', 'write', 'apply_patch', 'bash', 'pwsh']
const web = ['web_search', 'web_fetch']
const browser = /\b(?:chrome|chromium|browser)\b|浏览器/iu
const otherBrowser = /\b(?:firefox|safari|microsoft edge|edge browser|(?:in|use|using|open) edge|brave|opera|vivaldi|arc browser)\b|火狐/iu
const native = /\b(?:desktop|computer use|native app|screenshot|screen)\b|桌面|电脑操作|屏幕|截图/iu
const interaction = /\b(?:click|fill|choose|select|tick|untick|check off|type|submit|press|expand|collapse)\b|点击|填写|填入|输入|选中|勾选|提交|展开|收起/iu
const navigation = /\b(?:open|go to|navigate to|visit|launch)\b|打开|访问|前往/iu
const publicResearch = /\b(?:research|sources|online|public web|internet|search the web)\b|调研|联网|搜索引擎/iu
const url = /https?:\/\/[^\s，。；！？]+/giu
const tabs = /\btabs?\b(?! (?:key|characters?|indentation|width|size|to spaces)\b)|标签页|頁籤/iu
const launchApp = /\b(?:open|launch|activate) (?:codex|chatgpt)\b/iu
const desktopAction = /\b(?:hover(?:ing)? (?:over|on|the)|(?:open|start|create) (?:a )?new chat)\b|鼠标悬停|新建聊天/iu
const scrollAction = /\bscroll(?:ing)? (?:up|down|left|right|back|to|through|in|the)\b|(?:向[上下左右]|往[上下左右])滚动|滚动到/iu
const groups: readonly [RegExp, readonly string[]][] = [
  [/\b(?:fix|debug|refactor|implement|edit|patch|modify|update|build|tests?|install)\b|修复|调试|实现|修改|测试/iu, modify],
  [/\b(?:terminal|shell|command|git|run|npm|pnpm|pytest|cargo|makefile)\b|终端|执行/iu, modify],
  [/\b(?:plugins?|cordis|presets?|extensions?)\b|插件|预设/iu, ['cordis_inspect_list', 'cordis_inspect_query', 'plugin_manager']],
  [/\b(?:official|release notes|changelogs?|docs? page|documentation page|these days|recommended way|best practices?)\b/iu, web],
  [/\bmcps?\b|model context protocol/iu, ['mcp_server_manager']],
  [/\b(?:delegate|subagents?|parallel)\b|子代理|并行/iu, ['subagent', 'subagent_fork', 'list_agents']],
  [/\bworkflows?\b|工作流/iu, ['workflow']],
  [/\bgoals?\b|目标/iu, ['create_goal', 'get_goal', 'update_goal']],
  [/\b(?:jobs?|background)\b|后台/iu, ['job_list', 'job_output', 'job_kill']],
  [/\b(?:images?|illustration|photo)\b|图片|插图/iu, ['image_gen', 'read_image']],
  [/\b(?:plan|tasks?|checklist)\b|计划|任务/iu, ['todo_write', 'ask_user_question', 'exit_plan_mode']],
  [/\b(?:deliver|presentation|pdf|spreadsheet|document|slides)\b|交付|文档|表格/iu, ['present', 'write', 'read']],
]

const noTools = /\b(?:no tools?|without (?:using )?(?:any )?tools|do(?:n['’]t| not) use (?:any )?tools?)\b|(?:不要|不用|禁止)使用工具/iu
const local = /\b(?:codebase|repo|repository|projects?|files?|directory|directories|folders?|workspace|locally)\b|代码库|项目|文件|本地/iu
const file = /(?:^|[\s/'"`])(?:\.{0,2}\/|[\w.-]+\.(?:[cm]?[jt]sx?|py|go|rs|rb|java|cpp|css|html|json|ya?ml|toml|sh|md)\b)/iu
const online = /https?:\/\/|\b(?:online|research|browse|url|internet|web(?! (?:app|server|client)\b))\b|网页|联网|搜索引擎|调研/iu
const searchTerms = /\b(?:search|sources|latest)\b|搜索/iu
const offline = /\b(?:offline|no web|without (?:the )?(?:web|internet)|do(?:n't| not) search)\b|离线|不要联网/iu
const memoryRequest = /\b(?:remember|recall|(?:previous|prior|past|other) chats?|project memory|earlier decisions?)\b|记住|回忆|之前聊过|历史对话/iu

/** Strip browser observations before matching tasks, continuations or memories.
 * @param request - direct chat input.
 * @returns Only the typed question.
 */
export function question(request: string): string {
  const context = request.search(/\n\n\[fi · Chrome (?:page|tab request)\]\n/u)
  return (context < 0 ? request : request.slice(0, context)).trim()
}

/** Whether a task expressly rules out using tools.
 * @param request - typed question.
 * @returns True when documentation should stay minimal.
 */
export function rulesOutTools(request: string): boolean {
  return noTools.test(request)
}

/** Whether a request needs no tool guidance of its own.
 * @param request - typed question.
 * @returns True for a greeting, thanks or a request that rules out tools.
 */
export function avoidsTools(request: string): boolean {
  return rulesOutTools(request) || /^(?:hello|hi|thanks?|thank you|你好|谢谢)[.!。！]*$/iu.test(request)
}

/**
 * Select SDK documentation without changing the scope's permissions.
 * @param request - the active human task.
 * @param project - whether the working directory contains a project marker.
 * @param names - current visible bindings, including plugin tools.
 * @param chromeActive - whether this agent recently operated a tab through the connected tool.
 * @returns SDK binding names to document in full.
 */
export function selectBindings(request: string, project: boolean, names: readonly string[], chromeActive = false): Set<string> {
  request = question(request)
  const selected = new Set([discovery, 'skill'])
  if (avoidsTools(request)) return selected
  const words = request.replace(url, ' ')
  const workspace = local.test(words) || file.test(words)
  const coding = workspace || /\b(?:code|function|script|program|class|algorithm|sql)\b|代码|函数|脚本/iu.test(words)
  const writing = /\b(?:write|draft|compose|rewrite)\b|撰写|写/iu.test(words)
  const search = searchTerms.test(words)
  const tabTask = tabs.test(words)
  const scrolling = scrollAction.test(words)
  const namedBrowser = otherBrowser.test(words)
  const appTask = native.test(words) || launchApp.test(words) || desktopAction.test(words)
  const browse = browser.test(words) || namedBrowser
  const directUrl = words !== request && (interaction.test(words) || navigation.test(words))
  const research = publicResearch.test(words)
  const followUp = chromeActive && interaction.test(words) && !coding && !research
  const browserTask = browse && (!(search || research)
    || /\b(?:in|use|using) (?:chrome|chromium|the browser|firefox|safari|(?:microsoft )?edge|brave|opera|vivaldi|arc)\b/iu.test(words))
  const interact = tabTask || scrolling || directUrl || browserTask
  const chromeTask = names.includes('chrome') && !namedBrowser && !appTask
    && (interact || followUp || /\bthis page\b|当前网页/iu.test(words))
  const projectTask = project && !writing && !tabTask && !browse && !chromeTask && !online.test(request)
  const inspecting = projectTask || /\b(?:inspect|review|read|trace)\b|检查|审查/iu.test(request)
  // Most project chats edit or run something. Documenting those tools with the first request avoids a later lookup.
  const working = projectTask && !scrolling && !interact && !appTask
  const add = (tools: readonly string[]) => { for (const name of tools) selected.add(name) }
  if (chromeTask) add(['chrome'])
  else if (interact || appTask || /\bclick\b|点击/iu.test(words)) add(['cua', 'read_image'])
  if (working || (writing && coding)) add(modify)
  else if (coding || (!scrolling && !chromeTask && inspecting)) add(inspect)
  for (const [pattern, tools] of groups) {
    if (pattern.test(words)) add(tools)
  }
  const visible = new Set(names)
  for (const [name] of words.matchAll(/[\p{L}\p{N}_-]+/gu)) {
    if (name === 'chrome' && !words.includes('tools.chrome') && words !== 'chrome') continue
    if (name === 'read' && (scrolling || chromeTask) && !coding && !request.includes('tools.read')) continue
    if (name === 'write' && !coding && !request.includes('tools.write') && request !== 'write') continue
    if (visible.has(name)) selected.add(name)
  }
  if (offline.test(request)) {
    for (const name of web) selected.delete(name)
  } else if (research || (!interact && !chromeTask && (online.test(request) || (search && !coding)))) add(web)
  if (names.includes(recallMemoryTool) && memoryRequest.test(words)) selected.add(recallMemoryTool)
  return selected
}
