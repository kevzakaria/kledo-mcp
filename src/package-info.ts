import manifest from '../package.json' with { type: 'json' }

const { name, version } = manifest
export const KLEDO_MCP_SERVER_INFO = { name, version } as const
export const KLEDO_MCP_USER_AGENT = `${name}/${version}`
