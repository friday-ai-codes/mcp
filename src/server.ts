/**
 * Friday MCP stdio server。
 *
 * 每个工具调用透传到 POST {baseUrl}/api/mcp/tools/{name}/（Bearer PAT）。
 *
 * 审计串联：会话内记住服务端返回的最新 run_id，后续请求自动带
 * X-Friday-Run-ID，使多步 workflow 在 Friday Interaction Ledger 里
 * 聚合为同一条轨迹。
 *
 * 轮询节流：蓝图轮询工具按服务端 poll_after_ms 与 429 retry_after_ms 在本地节流
 * （见 pollPacing.ts），从不自动重发。重试时长放在结果 _meta['friday/retry_after_ms']。
 *
 * 错误信封：所有错误结果在 _meta['friday/error'] 携带 {error_code, http_status, retryable,
 * run_id[, retry_scope]}。SDK 客户端即使对 isError 结果也按 outputSchema 校验 structuredContent，
 * 而多数工具的 outputSchema 只描述成功形状，因此仅在该工具 outputSchema 接受时保留
 * structuredContent（带错误分支的蓝图工具），否则删除，避免客户端抛 -32602 丢失错误码。
 *
 * 容错：缺配置 / 401 / 403 / 非 200 / 网络错误一律返回 isError 文本，
 * 绝不抛异常崩掉 stdio 进程；PAT 绝不进入任何返回文本或日志。
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from '@modelcontextprotocol/sdk/types.js'
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv'
import type { ToolResult } from './errors.js'
import { clientError, finalizeError, httpError, localThrottled, retryAfterMs } from './errors.js'
import { isPacedTool, pacingKey, PollPacer, sessionIds } from './pollPacing.js'
import { isObject, persistConfirmedHandoff, success } from './resultAdapters.js'
import type { FridayConfig } from './config.js'
import { resolveConfig } from './config.js'
import { FRIDAY_TOOLS } from './tools.js'
import type { Toolset } from './toolsets.js'
import { CURRENT_REPOSITORY_TOOLS, toolsetOf } from './toolsets.js'
import { SERVER_VERSION } from './packageIdentity.js'

export const SERVER_NAME = 'friday'
export { SERVER_VERSION }

const provider = new AjvJsonSchemaValidator()
const toolsByName = new Map(FRIDAY_TOOLS.map(tool => [tool.name, {
  ...tool,
  validate: provider.getValidator(tool.outputSchema),
  diagnostic: tool.inputSchema.anyOf !== undefined && tool.name.startsWith('get_blueprint_'),
  validateInput: provider.getValidator(tool.inputSchema),
}]))

const REQUEST_TIMEOUT_MS = 120_000
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Session correlation is forwarded only after accepting a response from the service. */
export class RunContext {
  runId: string | null = null
  /** Per-session local pacing for blueprint polling tools. */
  readonly pacing = new PollPacer()
}

/**
 * 执行单次工具调用（导出便于单测，不依赖 MCP transport）。
 *
 * 所有出口（含 persistConfirmedHandoff 的本地错误）统一经 finalizeError 规整错误信封。
 */
export interface ServerOptions {
  /** 启用的工具集；缺省全部（兼容直接调用 callFridayTool 的单测与旧行为）。 */
  toolsets?: Set<Toolset>
  /** 当前仓项目路径；find_code 未带 from_repository 时自动补上。 */
  currentRepository?: string | null
}

export async function callFridayTool(
  toolName: string,
  args: Record<string, unknown>,
  runContext: RunContext,
  fetchImpl: typeof fetch = fetch,
  configResolver: () => FridayConfig | null = resolveConfig,
  options: ServerOptions = {},
): Promise<ToolResult> {
  if (options.toolsets && toolsByName.has(toolName) && !options.toolsets.has(toolsetOf(toolName)))
    return finalizeError(clientError('tool_not_enabled', runContext.runId))
  if (options.currentRepository && CURRENT_REPOSITORY_TOOLS.has(toolName) && !args.from_repository)
    args = { ...args, from_repository: options.currentRepository }
  const tool = toolsByName.get(toolName)
  const result: ToolResult = tool
    ? await dispatchFridayTool(tool, args, runContext, fetchImpl, configResolver)
    : clientError('mcp_unknown_tool', runContext.runId)
  return finalizeError(result, tool && (value => tool.validate(value).valid))
}

async function dispatchFridayTool(
  tool: NonNullable<ReturnType<typeof toolsByName.get>>,
  args: Record<string, unknown>,
  runContext: RunContext,
  fetchImpl: typeof fetch,
  configResolver: () => FridayConfig | null,
): Promise<ToolResult> {

  if (tool.diagnostic && !tool.validateInput(args).valid)
    return httpError(400, { error_code: 'invalid_params', retryable: false }, runContext.runId)

  const config = configResolver()
  if (!config)
    return clientError('mcp_config_missing', runContext.runId)

  const pacing = runContext.pacing
  const paceKey = isPacedTool(tool.name, tool.diagnostic) ? pacingKey(tool.name, args ?? {}) : null
  if (paceKey !== null) {
    const remaining = pacing.remaining(paceKey)
    if (remaining !== null)
      return localThrottled(remaining, runContext.runId)
  }

  const url = `${config.baseUrl}${tool.endpoint}`
  const headers: Record<string, string> = {
    'Authorization': `Bearer ${config.accessToken}`,
    'Content-Type': 'application/json',
  }
  if (runContext.runId)
    headers['X-Friday-Run-ID'] = runContext.runId

  let resp: Response
  let bytes: Uint8Array
  const sentAt = pacing.clock()
  try {
    resp = await fetchImpl(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(args ?? {}),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    })
    bytes = new Uint8Array(await resp.arrayBuffer())
  }
  catch (error) {
    const timeout = error instanceof Error && ['TimeoutError', 'AbortError'].includes(error.name)
    return clientError(timeout ? 'mcp_timeout' : 'mcp_network_error', runContext.runId)
  }

  let body: unknown
  try {
    body = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  }
  catch {
    if (resp.ok)
      return clientError('mcp_invalid_json', runContext.runId, resp.status)
  }
  if (!resp.ok) {
    const envelope = isObject(body) ? body : {}
    const id = envelope.run_id ?? resp.headers.get('X-Friday-Run-ID')
    if (typeof id === 'string' && uuidPattern.test(id) && !id.includes(config.accessToken))
      runContext.runId = id
    const error = httpError(resp.status, envelope, runContext.runId, resp.headers)
    if (paceKey !== null && resp.status === 429)
      pacing.recordThrottle(paceKey, sentAt, retryAfterMs(envelope, resp.headers), sessionIds(args))
    if (tool.diagnostic && envelope.retry_scope === tool.name)
      return { ...error, structuredContent: { ...error.structuredContent, retry_scope: tool.name } }
    return error
  }
  const operationTool = tool.name === 'start_technical_blueprint' || tool.name === 'get_blueprint_operation'
  if (!isObject(body) || ((operationTool || tool.diagnostic) && 'error_code' in body) || !tool.validate(body).valid)
    return clientError('mcp_manifest_mismatch', runContext.runId, resp.status)

  // Reject accidental credential echoes even on a schema-valid HTTP 200.
  const serialized = JSON.stringify(body)
  if (serialized.includes(config.accessToken) || /friday_pat_[A-Za-z0-9_-]{20,}/.test(serialized))
    return clientError('mcp_manifest_mismatch', runContext.runId, resp.status)
  const id = body.run_id
  if (typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id))
    runContext.runId = id
  if (paceKey !== null)
    pacing.recordPoll(paceKey, sentAt, body.poll_after_ms, sessionIds(args, body))
  else if (!tool.annotations.readOnlyHint)
    pacing.clearSession(sessionIds(args, body))
  if (tool.name === 'get_confirmed_blueprint_handoff')
    return persistConfirmedHandoff(bytes, body, args, typeof id === 'string' ? id : null)
  return success(body)
}

export function createServer(options: ServerOptions = {}): Server {
  const server = new Server(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { capabilities: { tools: {} } },
  )
  const runContext = new RunContext()
  const enabled = options.toolsets

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: FRIDAY_TOOLS.filter(t => !enabled || enabled.has(toolsetOf(t.name))).map(t => ({
      name: t.name,
      title: t.annotations.title,
      description: t.description,
      inputSchema: t.inputSchema,
      outputSchema: t.outputSchema,
      annotations: t.annotations,
    })),
  }))

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const { name, arguments: args } = request.params
    return callFridayTool(name, (args ?? {}) as Record<string, unknown>, runContext, fetch, resolveConfig, options)
  })

  return server
}

export async function runStdioServer(options: ServerOptions = {}): Promise<void> {
  const server = createServer(options)
  const transport = new StdioServerTransport()
  await server.connect(transport)
}
