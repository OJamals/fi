/**
 * `model` namespace dictionaries.
 *
 * `trigger.selectAria` intentionally matches `trigger.fallback` but remains a
 * separate key: the visible fallback label and the accessible name of
 * an unset trigger are free to diverge per locale, and folding it into
 * `trigger.aria` would announce the degenerate "Select model, current Select
 * model".
 */

/** Simplified Chinese dictionary (the key-set source of truth). */
export const zh = {
  'chat.title': '对话设置',
  'chat.description': '设置将应用于本对话的后续请求，切换模型后仍然有效。',
  'chat.custom': '已自定义',
  'chat.instructions': '模型指令',
  'chat.example': '例如，先给出结论，再列出假设。',
  'chat.temperature': '温度',
  'chat.output': '最大输出词元数',
  'chat.hint': '留空以使用默认值。温度范围为 0 至 2，部分模型不支持调节温度。',
  'chat.reset': '恢复默认值',
  'chat.cancel': '取消',
  'chat.save': '保存',
  'chat.close': '关闭',
  'provider.account': 'DeepSeek 账号',
  'command.label': '模型',
  'command.description': '选择本会话使用的模型',
  'option.loadError': '目录加载失败：{message}',
  'trigger.fallback': '请选择模型',
  'trigger.loading': '正在加载模型…',
  'trigger.selectAria': '请选择模型',
  'trigger.aria': '选择模型，当前 {model}',
  'trigger.ariaEffort': '选择模型，当前 {model}，推理等级 {effort}',
  'menu.aria': '模型与推理等级',
  'menu.model': '模型',
  'menu.effort': '推理等级',
  'search.models': '搜索模型',
  'group.subscriptions': '订阅服务',
  'effort.providerDefault': 'Default',
  'status.loading': '正在刷新模型列表…',
  'error.action': '模型操作失败：{message}',
  'error.sessionInUse': '当前会话已被占用，可能是其他正在运行的 fi 导致的（如其他 fi-cli web、桌面端），请退出其他正在运行的 fi 后重试。',
  'action.reload': '重新加载',
  'warning.groupLoad': '{name} 加载失败：{message}',
  'search.placeholder': '搜索模型…',
  'search.clear': '清除搜索',
  'search.empty': '没有匹配的模型。',
  'empty.models': '没有可用的模型。',
  'empty.search': '没有匹配的模型。',
  'empty.efforts': '当前模型未提供推理等级。',
} satisfies Record<string, string>

/** The model namespace key union. */
export type ModelKey = keyof typeof zh

/** English dictionary, checked complete against the zh key set. */
export const en = {
  'chat.title': 'Chat settings',
  'chat.description': 'Applies to future requests in this chat, even when you switch models.',
  'chat.custom': 'Custom',
  'chat.instructions': 'Model instructions',
  'chat.example': 'For example, lead with the answer and list your assumptions.',
  'chat.temperature': 'Temperature',
  'chat.output': 'Max output tokens',
  'chat.hint': 'Leave fields blank for defaults. Temperature ranges from 0 to 2. Some models limit or ignore it.',
  'chat.reset': 'Reset to defaults',
  'chat.cancel': 'Cancel',
  'chat.save': 'Save',
  'chat.close': 'Close',
  'provider.account': 'DeepSeek Account',
  'command.label': 'Model',
  'command.description': 'Select the model for this conversation',
  'option.loadError': 'Catalog failed to load: {message}',
  'trigger.fallback': 'Select model',
  'trigger.loading': 'Loading models…',
  'trigger.selectAria': 'Select model',
  'trigger.aria': 'Select model, current {model}',
  'trigger.ariaEffort': 'Select model, current {model}, reasoning effort {effort}',
  'menu.aria': 'Model and reasoning effort',
  'menu.model': 'Model',
  'menu.effort': 'Effort',
  'search.models': 'Search models',
  'group.subscriptions': 'Subscriptions',
  'effort.providerDefault': 'Default',
  'status.loading': 'Refreshing model list…',
  'error.action': 'Model operation failed: {message}',
  'error.sessionInUse': 'This session is already in use, possibly by another running fi instance (such as fi-cli web or the desktop app). Quit other running fi instances and try again.',
  'action.reload': 'Reload',
  'warning.groupLoad': '{name} failed to load: {message}',
  'search.placeholder': 'Search models…',
  'search.clear': 'Clear search',
  'search.empty': 'No matching models.',
  'empty.models': 'No models available.',
  'empty.search': 'No matching models.',
  'empty.efforts': 'This model provides no reasoning effort levels.',
} satisfies Record<ModelKey, string>
