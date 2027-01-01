import type { Register } from 'claude-code'

// Personal tooling: this mod does nothing in D8 projects (work), by design.
export const isD8 = (cwd: string): boolean => /\/Projects\/D8(\/|$)/i.test(cwd)

export type Pointer = { kind: 'path' | 'command' | 'skill'; value: string; line: number }

export type Ctx = {
  cwd: string
  home: string
  /** Directory of the CLAUDE.md the pointer came from. */
  fileDir: string
  /** The global ~/.claude/CLAUDE.md: its relative paths mean "in the project", so they are not checked. */
  isGlobal: boolean
  exists: (path: string) => Promise<boolean>
  commands: ReadonlySet<string>
  skillExists: (name: string) => Promise<boolean>
}

const NOISE = /[\s*<>{}\[\]$|]/

const looksLikePath = (t: string): boolean => {
  if (!t.includes('/') || t.includes('://') || t.startsWith('git@') || t.startsWith('@')) return false
  if (/^(~|\.{1,2})?\//.test(t)) return true
  return t.endsWith('/') || /\.[A-Za-z0-9]{1,6}$/.test(t)
}

/** Backticked paths, `/commands`, and "`name` skill" mentions; fenced code blocks are ignored. */
export const extractPointers = (markdown: string): Pointer[] => {
  const out: Pointer[] = []
  let inFence = false
  markdown.split('\n').forEach((text, i) => {
    if (/^\s*```/.test(text)) {
      inFence = !inFence
      return
    }
    if (inFence) return
    const line = i + 1
    for (const m of text.matchAll(/`([^`\n]+)`/g)) {
      const t = m[1]
      if (!t || NOISE.test(t)) continue
      if (/^\/[a-z][a-z0-9-]*$/.test(t)) out.push({ kind: 'command', value: t.slice(1), line })
      else if (looksLikePath(t)) out.push({ kind: 'path', value: t, line })
    }
    for (const m of text.matchAll(/`([a-z0-9][a-z0-9_-]*)`\s+skills?\b/gi)) if (m[1]) out.push({ kind: 'skill', value: m[1], line })
    for (const m of text.matchAll(/\bskills?\s*[:→-]\s*`([a-z0-9][a-z0-9_-]*)`/gi)) if (m[1]) out.push({ kind: 'skill', value: m[1], line })
  })
  const seen = new Set<string>()
  return out.filter(p => {
    const key = `${p.kind}:${p.value}:${p.line}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

const join = (a: string, b: string): string => `${a.replace(/\/$/, '')}/${b.replace(/^\.\//, '')}`

/** Where a path pointer might live; absolute and ~ paths have one home, repo-style paths have a few. */
export const pathCandidates = (value: string, ctx: Pick<Ctx, 'cwd' | 'home' | 'fileDir'>): string[] => {
  if (value.startsWith('~/')) return [join(ctx.home, value.slice(2))]
  if (value.startsWith('/')) return [value, join(ctx.cwd, value.slice(1)), join(ctx.fileDir, value.slice(1))]
  return [join(ctx.fileDir, value), join(ctx.cwd, value)]
}

/** The pointers that do not resolve. Relative paths in the global file are skipped, not judged. */
export const findStale = async (pointers: Pointer[], ctx: Ctx): Promise<Pointer[]> => {
  const stale: Pointer[] = []
  for (const p of pointers) {
    if (p.kind === 'command') {
      if (!ctx.commands.has(p.value)) stale.push(p)
    } else if (p.kind === 'skill') {
      if (!(await ctx.skillExists(p.value))) stale.push(p)
    } else {
      const isRelative = !/^(~|\/)/.test(p.value)
      if (isRelative && ctx.isGlobal) continue
      let found = false
      for (const c of pathCandidates(p.value, ctx)) {
        if (await ctx.exists(c)) {
          found = true
          break
        }
      }
      if (!found) stale.push(p)
    }
  }
  return stale
}

/** CLAUDE.md files that apply from cwd: the global one, then each directory from home down to cwd. */
export const claudeMdCandidates = (cwd: string, home: string): string[] => {
  const h = home.replace(/\/$/, '')
  const c = cwd.replace(/\/$/, '')
  const files = [`${h}/.claude/CLAUDE.md`]
  const dirs: string[] = []
  if (c === h || c.startsWith(`${h}/`)) {
    let d = c
    while (d.length > h.length) {
      dirs.unshift(d)
      d = d.slice(0, d.lastIndexOf('/'))
    }
  } else dirs.push(c)
  for (const d of dirs) files.push(`${d}/CLAUDE.md`, `${d}/.claude/CLAUDE.md`)
  return files
}

export type Finding = { file: string; pointer: Pointer }

export const formatReport = (findings: Finding[]): string => {
  if (findings.length === 0) return 'No stale pointers: every path, command and skill named in your CLAUDE.md files resolves.'
  const label = { path: 'path', command: 'command', skill: 'skill' } as const
  const byFile = new Map<string, Finding[]>()
  for (const f of findings) byFile.set(f.file, [...(byFile.get(f.file) ?? []), f])
  const lines = [`${findings.length} stale pointer(s):`]
  for (const [file, list] of byFile) {
    lines.push('', file)
    for (const { pointer: p } of list) lines.push(`  line ${p.line}: ${label[p.kind]} ${p.kind === 'command' ? '/' : ''}${p.value}`)
  }
  lines.push('', 'Not checked: Notion pages and databases, URLs, and relative paths in the global file.')
  return lines.join('\n')
}

const SKILL_ROOT_DEPTH = '7'

const scan = async ($: any, cwd: string): Promise<Finding[]> => {
  const home = (await $.env.get('HOME')) ?? ''
  if (!home) return []
  const commands = new Set<string>((await $.command.list()).map((c: { name: string }) => c.name))
  const exists = (p: string): Promise<boolean> => $.fs.exists(p)
  const skillCache = new Map<string, boolean>()
  const skillExists = async (name: string): Promise<boolean> => {
    if (!skillCache.has(name)) {
      const roots = [`${home}/.claude`, `${cwd}/.claude`].filter(r => r !== '')
      const r = await $.process.run(
        ['find', ...roots, '-maxdepth', SKILL_ROOT_DEPTH, '-path', `*/${name}/SKILL.md`, '-print', '-quit'],
        { timeoutMs: 5000 },
      )
      skillCache.set(name, r.stdout.trim() !== '')
    }
    return skillCache.get(name) as boolean
  }

  const findings: Finding[] = []
  for (const file of claudeMdCandidates(cwd, home)) {
    if (!(await exists(file))) continue
    const text: string = await $.fs.read(file)
    const fileDir = file.slice(0, file.lastIndexOf('/')).replace(/\/\.claude$/, '')
    const isGlobal = file === `${home.replace(/\/$/, '')}/.claude/CLAUDE.md`
    const stale = await findStale(extractPointers(text), { cwd, home, fileDir, isGlobal, exists, commands, skillExists })
    for (const pointer of stale) findings.push({ file, pointer })
  }
  return findings
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    if (isD8(e.cwd)) return next(e)
    await $.command.register({ name: 'pointers', description: 'Check that the paths, commands and skills in your CLAUDE.md files still exist' })
    try {
      const findings = await scan($, e.cwd)
      if (findings.length > 0) $.ui.toast(`stale-pointers: ${findings.length} unresolved in CLAUDE.md. Run /pointers.`)
    } catch {
      // a failed check must never block the session
    }
    return next(e)
  })

  on('command.run', { command: 'pointers' }, async $ => {
    const cwd = await $.session.cwd()
    if (isD8(cwd)) return { text: 'stale-pointers is off in D8 projects (personal tooling only).' }
    return { text: formatReport(await scan($, cwd)) }
  }).catch(() => ({ text: 'stale-pointers failed while scanning. Nothing was changed.' }))
}
