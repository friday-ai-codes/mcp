import { describe, expect, it, vi } from 'vitest'
import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { callFridayTool, createServer, RunContext } from '../src/server.js'
import { FRIDAY_TOOLS } from '../src/tools.js'
import {
  detectCurrentRepository,
  parseToolsets,
  projectPathFromRemote,
  toolsetOf,
  toolsetsFromArgs,
} from '../src/toolsets.js'

const CONFIG = { baseUrl: 'https://friday.example.com', accessToken: 'friday_pat_test' }
const RECALL = [
  'describe_api',
  'expand_code_context',
  'find_code',
  'get_repository',
  'get_repository_file',
  'grep_repository',
  'list_repository_files',
  'route_repositories',
  'search_rag_chunks',
]

describe('toolsets', () => {
  it('每个目录里的工具都归属一个工具集，召回集正好是 9 个且 sop 集正好是 21 个', () => {
    const recall = FRIDAY_TOOLS.filter(t => toolsetOf(t.name) === 'recall').map(t => t.name).sort()
    expect(recall).toEqual(RECALL)
    const sop = FRIDAY_TOOLS.filter(t => toolsetOf(t.name) === 'sop').map(t => t.name).sort()
    expect(sop).toHaveLength(21)
    expect(sop.every(name => name.startsWith('sop_'))).toBe(true)
    expect(FRIDAY_TOOLS.every(t => ['recall', 'project', 'sop', 'delivery'].includes(toolsetOf(t.name)))).toBe(true)
  })

  it('解析参数：默认 recall+project、sop 独立启用、delivery 向后兼容含 sop、all 全开、argv 优先于环境变量', () => {
    expect([...parseToolsets(undefined)]).toEqual(['recall', 'project'])
    expect([...parseToolsets('sop')]).toEqual(['sop'])
    expect([...parseToolsets('delivery')].sort()).toEqual(['delivery', 'sop'])
    expect([...parseToolsets('all')].sort()).toEqual(['delivery', 'project', 'recall', 'sop'])
    expect([...parseToolsets('recall, project, bogus')].sort()).toEqual(['project', 'recall'])
    expect([...parseToolsets('bogus')]).toEqual(['recall', 'project'])
    expect([...toolsetsFromArgs(['--toolsets', 'sop'], { FRIDAY_MCP_TOOLSETS: 'all' })]).toEqual(['sop'])
    expect([...toolsetsFromArgs(['--toolsets', 'delivery'], { FRIDAY_MCP_TOOLSETS: 'all' })].sort()).toEqual(['delivery', 'sop'])
    expect([...toolsetsFromArgs(['--toolsets=project'], {})]).toEqual(['project'])
    expect([...toolsetsFromArgs([], { FRIDAY_MCP_TOOLSETS: 'all' })].length).toBe(4)
  })

  it('默认列出召回 + 项目上下文工具；sop 仅列出 21 个 SOP 工具；delivery 兼容包含 sop；all 列出全部', async () => {
    const list = async (toolsets?: Set<any>) => {
      const [clientT, serverT] = InMemoryTransport.createLinkedPair()
      await createServer({ toolsets }).connect(serverT)
      const client = new Client({ name: 't', version: '0' })
      await client.connect(clientT)
      const { tools } = await client.listTools()
      await client.close()
      return tools.map(t => t.name).sort()
    }
    expect(await list(parseToolsets('recall'))).toEqual(RECALL)
    const defaults = await list(parseToolsets(undefined))
    expect(defaults).toEqual(FRIDAY_TOOLS.filter(t => ['recall', 'project'].includes(toolsetOf(t.name))).map(t => t.name).sort())
    expect(defaults).toContain('lookup_project_by_branch')
    expect(defaults).not.toContain('execute_coding_plan')
    expect(defaults).not.toContain('sop_draft_run')
    const sopOnly = await list(parseToolsets('sop'))
    expect(sopOnly).toHaveLength(21)
    expect(sopOnly).toContain('sop_catalog')
    expect(sopOnly).toContain('sop_draft_run')
    expect(sopOnly).not.toContain('execute_coding_plan')
    const deliveryCompat = await list(parseToolsets('delivery'))
    expect(deliveryCompat).toContain('sop_draft_run')
    expect(deliveryCompat).toContain('execute_coding_plan')
    expect((await list(parseToolsets('all'))).length).toBe(FRIDAY_TOOLS.length)
  })

  it('调用未开启的工具直接返回 tool_not_enabled，不访问服务端', async () => {
    const fetchMock = vi.fn()
    const result = await callFridayTool(
      'execute_coding_plan',
      { plan_id: 'x' },
      new RunContext(),
      fetchMock as any,
      () => CONFIG,
      { toolsets: parseToolsets('recall') },
    )
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result)).toContain('tool_not_enabled')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('find_code 自动补当前仓，显式参数优先', async () => {
    const bodies: any[] = []
    const fetchMock = vi.fn(async (_url: string, init: any) => {
      bodies.push(JSON.parse(init.body))
      return new Response(JSON.stringify({ run_id: 'r' }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const options = { toolsets: parseToolsets('recall'), currentRepository: 'frontend/onion-learning' }
    await callFridayTool('find_code', { query: 'q' }, new RunContext(), fetchMock as any, () => CONFIG, options)
    await callFridayTool('find_code', { query: 'q', from_repository: 'frontend/study-app' }, new RunContext(), fetchMock as any, () => CONFIG, options)
    expect(bodies[0].from_repository).toBe('frontend/onion-learning')
    expect(bodies[1].from_repository).toBe('frontend/study-app')
  })

  it('从 git 远端推出项目路径；FRIDAY_REPOSITORY 优先；不是 git 仓时为 null', () => {
    expect(projectPathFromRemote('git@gitlab.yc345.tv:frontend/onion-learning.git')).toBe('frontend/onion-learning')
    expect(projectPathFromRemote('https://gitlab.yc345.tv/teacher/fe/padh5.git')).toBe('teacher/fe/padh5')
    expect(projectPathFromRemote('ssh://git@gitea.example.com:222/zaneliu/friday-ai.git')).toBe('zaneliu/friday-ai')
    expect(detectCurrentRepository({ FRIDAY_REPOSITORY: 'backend/x' }, () => 'git@h:a/b.git')).toBe('backend/x')
    expect(detectCurrentRepository({}, () => 'git@h:a/b.git')).toBe('a/b')
    expect(detectCurrentRepository({}, () => { throw new Error('not a git repo') })).toBeNull()
  })
})
