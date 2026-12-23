// Isolated adapters for real AI clients. Each run gets its own home, working
// directory and MCP configuration. Sign-in is the client's own existing login.
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

const baseEnv = (extra = {}) => ({
  PATH: process.env.PATH,
  HOME: homedir(),
  USER: process.env.USER,
  LOGNAME: process.env.LOGNAME,
  SHELL: '/bin/sh',
  LANG: 'en_US.UTF-8',
  TERM: 'dumb',
  ...extra,
})
const lines = (stdout) =>
  stdout.split('\n').flatMap((line) => {
    try {
      return line.trim().startsWith('{') ? [JSON.parse(line)] : []
    } catch {
      return []
    }
  })

export const clients = {
  'claude-code': {
    label: 'Claude Code',
    command: 'claude',
    model: 'claude-sonnet-5-5',
    prepare({ work, server, prompt, model }) {
      const config = join(work, '..', 'mcp.json')
      writeFileSync(config, JSON.stringify({ mcpServers: { kledo: { type: 'stdio', ...server } } }))
      return {
        args: [
          '-p', prompt, '--model', model,
          '--setting-sources', '', '--strict-mcp-config', '--mcp-config', config,
          '--tools', '', '--allowedTools', 'mcp__kledo__kledo_get,mcp__kledo__kledo_query,mcp__kledo__kledo_report',
          '--permission-mode', 'dontAsk', '--disable-slash-commands', '--no-chrome',
          '--no-session-persistence', '--output-format', 'stream-json', '--verbose',
        ],
        env: baseEnv({ CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1' }),
      }
    },
    parse(stdout) {
      const events = lines(stdout)
      const init = events.find((e) => e.type === 'system' && e.subtype === 'init')
      const result = events.find((e) => e.type === 'result')
      const blocks = events.filter((e) => e.type === 'assistant').flatMap((e) => e.message?.content ?? [])
      return {
        answer: result?.result ?? '',
        error: result?.is_error ? String(result.result ?? result.subtype) : undefined,
        model: Object.keys(result?.modelUsage ?? {}).join(',') || init?.model,
        discovered: init?.tools,
        toolsUsed: blocks.filter((b) => b.type === 'tool_use').map((b) => b.name),
        usage: result?.usage && { input: result.usage.input_tokens, output: result.usage.output_tokens },
      }
    },
  },
  codex: {
    label: 'Codex CLI',
    command: 'codex',
    model: 'gpt-6.3-astra',
    prepare({ home, work, server, prompt, model }) {
      symlinkSync(join(homedir(), '.codex', 'auth.json'), join(home, 'auth.json'))
      const quote = JSON.stringify
      writeFileSync(
        join(home, 'config.toml'),
        [
          `model = ${quote(model)}`,
          'model_reasoning_effort = "medium"',
          'approval_policy = "never"',
          'sandbox_mode = "read-only"',
          'web_search = "disabled"',
          'project_doc_max_bytes = 0',
          '[features]',
          ...['shell_tool', 'unified_exec', 'apps', 'plugins', 'hooks', 'memories', 'goals',
            'browser_use', 'browser_use_external', 'computer_use', 'in_app_browser', 'image_generation', 'view_image',
            'tool_suggest', 'skill_mcp_dependency_install', 'sleep_tool', 'remote_plugin', 'daemon_auto_start'].map((name) => `${name} = false`),
          '[agents]',
          'enabled = false',
          '[mcp_servers.kledo]',
          `command = ${quote(server.command)}`,
          `args = ${quote(server.args)}`,
          'required = true',
          'enabled_tools = ["kledo_get", "kledo_query", "kledo_report"]',
          'default_tools_approval_mode = "approve"',
          '',
        ].join('\n'),
      )
      return {
        args: ['exec', '--json', '--ephemeral', '--skip-git-repo-check', '-C', work, prompt],
        env: baseEnv({ CODEX_HOME: home }),
      }
    },
    parse(stdout) {
      const events = lines(stdout)
      const items = events.filter((e) => e.type === 'item.completed').map((e) => e.item)
      const failed = events.find((e) => e.type === 'turn.failed' || e.type === 'error')
      const usage = events.find((e) => e.type === 'turn.completed')?.usage
      return {
        answer: items.filter((i) => i.type === 'agent_message').at(-1)?.text ?? '',
        error: failed && JSON.stringify(failed.error ?? failed.message),
        toolsUsed: items
          .filter((i) => !['agent_message', 'reasoning', 'error', 'todo_list'].includes(i.type))
          .map((i) => i.tool ?? i.type),
        usage: usage && { input: usage.input_tokens, output: usage.output_tokens },
      }
    },
  },
  'antigravity-cli': {
    label: 'Antigravity CLI',
    command: 'agy',
    model: 'gemini-4-neon-medium',
    prepare({ home, server, prompt, model }) {
      // The CLI keeps its own login in the macOS keychain, found through HOME.
      mkdirSync(join(home, 'Library'), { recursive: true })
      symlinkSync(join(homedir(), 'Library', 'Keychains'), join(home, 'Library', 'Keychains'))
      mkdirSync(join(home, '.gemini', 'config'), { recursive: true })
      mkdirSync(join(home, '.gemini', 'antigravity-cli'), { recursive: true })
      writeFileSync(
        join(home, '.gemini', 'config', 'mcp_config.json'),
        JSON.stringify({ mcpServers: { kledo: server } }),
      )
      writeFileSync(
        join(home, '.gemini', 'antigravity-cli', 'settings.json'),
        JSON.stringify({
          permissions: {
            // This client loads MCP tool schemas from generated files, so that
            // one directory is readable. The user's home, with this repository
            // and its answers, is denied.
            allow: ['mcp(kledo/*)', `read_file(${join(home, '.gemini', 'antigravity-cli', 'mcp', 'kledo')})`],
            deny: [`read_file(${homedir()})`, 'command(*)', 'write_file(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)'],
          },
        }),
      )
      return {
        args: ['--model', model, '--disable-slash-commands', '--output-format', 'stream-json', '-p', prompt],
        env: baseEnv({ HOME: home, AGY_CLI_DISABLE_AUTO_UPDATE: '1' }),
      }
    },
    parse(stdout) {
      const events = lines(stdout)
      const init = events.find((e) => e.event === 'init')?.init
      const result = events.find((e) => e.event === 'result')?.result
      const steps = events
        .map((e) => e.step_update)
        .filter((step) => step?.step_type === 'tool' && step.state !== 'ACTIVE')
      // Reading a generated MCP schema file is tool discovery, not data access.
      const schemaRead = (step) =>
        step.tool_name === 'read_file' && /\/antigravity-cli\/mcp\/kledo\/\w+\.json$/.test(step.tool_info?.parameters?.Path ?? '')
      return {
        answer: result?.response ?? '',
        error: result && result.status !== 'SUCCESS' ? String(result.error ?? result.status) : undefined,
        model: init?.model,
        toolsUsed: steps
          .filter((step) => !schemaRead(step))
          .map((step) => (step.tool_name === 'call_mcp_tool' ? step.tool_info?.parameters?.ToolName : step.tool_name)),
        schemaReads: steps.filter(schemaRead).length,
        otherTools: steps
          .filter((step) => !schemaRead(step) && step.tool_name !== 'call_mcp_tool')
          .map((step) => ({ name: step.tool_name, state: step.state, parameters: step.tool_info?.parameters })),
        usage: result?.usage && { input: result.usage.input_tokens, output: result.usage.output_tokens },
      }
    },
  },
}
