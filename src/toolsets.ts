/**
 * 工具集（layer-code-recall 5.2 + programmable-sop-studio）：
 * 默认暴露「代码召回」与「项目上下文」工具；SOP 工作流与交付 / 蓝图类工具按需开启。
 *
 * - recall：找仓、找代码、读文件、接口契约、相关代码展开；
 * - project：项目上下文、项目记忆、交付知识、会话知识、代码图谱分析；
 * - sop：可编程 SOP 工作流（发现、资产、编排、静态校验、草稿隔离试运行、日志产物与控制）；
 * - delivery：其余交付执行工具（技术方案、蓝图、编码执行、MR、飞书）；向后兼容包含 sop。
 *
 * 选择方式：`--toolsets sop` / `--toolsets recall,project,sop` 或环境变量 `FRIDAY_MCP_TOOLSETS`；`all` 表示全部。
 */
import { execFileSync } from 'node:child_process'

export type Toolset = 'recall' | 'project' | 'sop' | 'delivery'
export const TOOLSETS: readonly Toolset[] = ['recall', 'project', 'sop', 'delivery']

const RECALL = new Set([
  'find_code',
  'describe_api',
  'expand_code_context',
  'route_repositories',
  'get_repository',
  'list_repository_files',
  'get_repository_file',
  'grep_repository',
  'search_rag_chunks',
])

const PROJECT = new Set([
  'lookup_project_by_branch',
  'search_project_context',
  'grep_project',
  'read_project_doc',
  'report_project_knowledge',
  'report_project_state',
  'search_delivery_knowledge',
  'get_entity_timeline',
  'get_related_entities',
  'search_learning_cases',
  'create_learning_case',
  'search_session_knowledge',
  'get_session_capture',
  'report_session_knowledge',
  'reverse_lookup_requirements',
  'find_related_chunks',
  'graph_query',
  'impact_analysis',
  'trace_call_path',
  'list_processes',
  'get_process',
  'detect_changes',
  'rename_preview',
])

export function toolsetOf(name: string): Toolset {
  if (RECALL.has(name))
    return 'recall'
  if (PROJECT.has(name))
    return 'project'
  if (name.startsWith('sop_'))
    return 'sop'
  return 'delivery'
}

/** 默认工具集：对齐默认核心技能包（friday / friday-dev / friday-memory / friday-recall）。 */
export const DEFAULT_TOOLSETS: readonly Toolset[] = ['recall', 'project']

/** 解析 `--toolsets` / 环境变量；未知值忽略，`delivery` 向后兼容自动包含 `sop`，最终为空时回落默认工具集。 */
export function parseToolsets(raw: string | undefined | null): Set<Toolset> {
  const values = String(raw ?? '').split(',').map(v => v.trim().toLowerCase()).filter(Boolean)
  if (values.includes('all'))
    return new Set(TOOLSETS)
  const picked = new Set(values.filter((v): v is Toolset => (TOOLSETS as readonly string[]).includes(v)))
  if (picked.has('delivery'))
    picked.add('sop')
  return picked.size ? picked : new Set<Toolset>(DEFAULT_TOOLSETS)
}

/** 从 argv（`--toolsets x` 或 `--toolsets=x`）与环境变量取工具集，argv 优先。 */
export function toolsetsFromArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): Set<Toolset> {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--toolsets')
      return parseToolsets(argv[i + 1])
    if (arg?.startsWith('--toolsets='))
      return parseToolsets(arg.slice('--toolsets='.length))
  }
  return parseToolsets(env.FRIDAY_MCP_TOOLSETS)
}

/** git 远端地址 → 项目路径（`git@gitlab.x:frontend/onion-learning.git` → `frontend/onion-learning`）。 */
export function projectPathFromRemote(remote: string): string {
  let u = String(remote ?? '').trim().replace(/\/+$/, '').replace(/\.git$/i, '')
  u = u.replace(/^(?:https?:\/\/|ssh:\/\/)?(?:[^@/]+@)?[^/:]+[:/](?:\d+\/)?/i, '')
  return u.toLowerCase()
}

/** 当前仓：`FRIDAY_REPOSITORY` 优先，否则读进程工作目录的 git remote；都没有时为 null。 */
export function detectCurrentRepository(
  env: NodeJS.ProcessEnv = process.env,
  readRemote: () => string = () => execFileSync('git', ['remote', 'get-url', 'origin'], {
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 3000,
  }).toString(),
): string | null {
  const explicit = String(env.FRIDAY_REPOSITORY ?? '').trim()
  if (explicit)
    return explicit
  try {
    const path = projectPathFromRemote(readRemote())
    return path || null
  }
  catch {
    return null
  }
}

/** 需要自动补 from_repository 的工具。 */
export const CURRENT_REPOSITORY_TOOLS = new Set(['find_code'])
