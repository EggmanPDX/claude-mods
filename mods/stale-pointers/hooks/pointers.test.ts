import { test, expect } from 'claude-code/testing'
import { extractPointers, findStale, claudeMdCandidates, formatReport, pathCandidates, isD8, type Ctx } from './register'

// Lines taken from a real global CLAUDE.md, plus the traps that would cause false positives.
const SAMPLE = [
  '> **Read at every session start:** `~/.claude/soul.md` and `~/.claude/user.md`.',
  '**Skills:** `~/.claude/skills/` — read SKILL.md before invoking.',
  '1. Invoke `handoff-summary` skill immediately',
  '2. Write output to `memory/last_handoff.md` in the current project',
  '- **Argument stress-testing** → `debate` skill',
  '| "Push to git" / `/ship` | `git pull --rebase && git push` on current project |',
  'Use `/dev` or `/resume`. Repos: `EggmanPDX/claude-config`, `gregg-eiler_d8taops/claude-config`.',
  'Per-project: `~/Projects/<workspace>/<project>/memory/last_handoff.md` and `https://example.com/a/b.md`.',
  'Env: `.env.local`, glob `~/Projects/*/CLAUDE.md`, and `owner/repo`.',
  '```',
  '`~/inside/a/fence.md` and `/ignored` and `nope` skill',
  '```',
  'Migrations live in `/supabase/migrations/`.',
].join('\n')

const base = { cwd: '/home/u/Projects/Egg/odin', home: '/home/u', fileDir: '/home/u/.claude' }

const ctx = (over: Partial<Ctx> = {}): Ctx => ({
  ...base,
  isGlobal: true,
  exists: async p => ['/home/u/.claude/soul.md', '/home/u/.claude/user.md', '/home/u/.claude/skills/'].includes(p),
  commands: new Set(['ship', 'resume']),
  skillExists: async n => n === 'handoff-summary',
  ...over,
})

const summary = (ps: { kind: string; value: string }[]) => ps.map(p => `${p.kind}:${p.value}`)

test('extracts paths, commands and skills; ignores prose, placeholders, URLs, globs, fences', () => {
  expect(summary(extractPointers(SAMPLE))).toEqual([
    'path:~/.claude/soul.md',
    'path:~/.claude/user.md',
    'path:~/.claude/skills/',
    'skill:handoff-summary',
    'path:memory/last_handoff.md',
    'skill:debate',
    'command:ship',
    'command:dev',
    'command:resume',
    'path:/supabase/migrations/',
  ])
})

test('reports line numbers', () => {
  const p = extractPointers(SAMPLE).find(x => x.value === 'debate')
  expect(p?.line).toBe(5)
})

test('global file: flags missing skills, commands and ~ paths; skips project-relative paths', async () => {
  const stale = await findStale(extractPointers(SAMPLE), ctx())
  expect(summary(stale)).toEqual([
    'skill:debate',
    'command:dev',
    'path:/supabase/migrations/',
  ])
})

test('project file: relative paths resolve against the file dir, then cwd', async () => {
  const p = extractPointers('Handoff: `memory/last_handoff.md`')
  const proj = ctx({ isGlobal: false, fileDir: '/home/u/Projects/Egg/odin' })
  expect(await findStale(p, { ...proj, exists: async x => x === '/home/u/Projects/Egg/odin/memory/last_handoff.md' })).toEqual([])
  expect(summary(await findStale(p, { ...proj, exists: async () => false }))).toEqual(['path:memory/last_handoff.md'])
})

test('leading-slash paths try absolute, cwd and file dir', () => {
  expect(pathCandidates('/supabase/migrations/', base)).toEqual([
    '/supabase/migrations/',
    '/home/u/Projects/Egg/odin/supabase/migrations/',
    '/home/u/.claude/supabase/migrations/',
  ])
  expect(pathCandidates('~/a/b.md', base)).toEqual(['/home/u/a/b.md'])
})

test('CLAUDE.md candidates: global first, then home down to cwd', () => {
  expect(claudeMdCandidates('/home/u/Projects/Egg/odin', '/home/u')).toEqual([
    '/home/u/.claude/CLAUDE.md',
    '/home/u/Projects/CLAUDE.md',
    '/home/u/Projects/.claude/CLAUDE.md',
    '/home/u/Projects/Egg/CLAUDE.md',
    '/home/u/Projects/Egg/.claude/CLAUDE.md',
    '/home/u/Projects/Egg/odin/CLAUDE.md',
    '/home/u/Projects/Egg/odin/.claude/CLAUDE.md',
  ])
  expect(claudeMdCandidates('/work/x', '/home/u')).toEqual(['/home/u/.claude/CLAUDE.md', '/work/x/CLAUDE.md', '/work/x/.claude/CLAUDE.md'])
})

test('report groups by file and names what is not checked', () => {
  expect(formatReport([])).toMatch(/No stale pointers/)
  const r = formatReport([{ file: '/a/CLAUDE.md', pointer: { kind: 'command', value: 'dev', line: 7 } }])
  expect(r).toMatch(/1 stale pointer/)
  expect(r).toMatch(/line 7: command \/dev/)
  expect(r).toMatch(/Not checked: Notion/)
})

test('off in D8 projects', () => {
  expect(isD8('/Users/g/Projects/D8/app')).toBe(true)
  expect(isD8('/Users/g/Projects/Egg/odin')).toBe(false)
})
