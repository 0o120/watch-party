import { clean, integer, record, token, validUser } from './protocol'

export const sizes = ['2160', '1080', '720', '480'] as const
export type Size = (typeof sizes)[number]
export const isSize = (value: unknown): value is Size => sizes.some((x) => x === value)
export const isBuffer = (v: unknown): v is number => v === 0 || v === 15 || v === 30 || v === 60
export const avatars = ['', '🦊', '🐼', '🐯', '🐸', '🐙', '🐳', '🐧', '🦉', '🚀', '🌙', '🍿', '🎬']
export const validAvatar = (n: unknown): n is number => integer(n, avatars.length - 1)
export function avatarText(name: string, n?: number) {
  return validAvatar(n) && n ? avatars[n] : (Array.from(name)[0]?.toUpperCase() ?? '?')
}

export type Access = 'default' | 'watch' | 'control' | 'cohost'
export type Poll = {
  id: string
  question: string
  choices: string[]
  totals: number[]
  closed: boolean
  mine: number
}
export type Chapter = { t: number; title: string }
export function validPoll(p: unknown): p is Poll {
  return (
    record(p) &&
    typeof p.id === 'string' &&
    /^[0-9a-f]{32}$/.test(p.id) &&
    typeof p.question === 'string' &&
    p.question.length > 0 &&
    p.question.length <= 120 &&
    Array.isArray(p.choices) &&
    p.choices.length >= 2 &&
    p.choices.length <= 6 &&
    p.choices.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 60) &&
    Array.isArray(p.totals) &&
    p.totals.length === p.choices.length &&
    p.totals.every((x) => integer(x, 24)) &&
    typeof p.closed === 'boolean' &&
    (p.mine === -1 || integer(p.mine, p.choices.length - 1))
  )
}
export function makePoll(question: string, choices: string[]): Poll | undefined {
  const list = choices.map(clean).filter(Boolean)
  const p = {
    id: token(),
    question: clean(question),
    choices: list,
    totals: list.map(() => 0),
    closed: false,
    mine: -1,
  }
  if (validPoll(p) && new Set(list.map((x) => x.toLowerCase())).size === list.length) return p
}
export class AccessList {
  readonly roles = new Map<string, Access>()
  readonly known = new Set<string>()
  readonly banned = new Map<string, string>()
  private grants = new Map<string, string>()
  everyone = false
  locked = false
  role(id: string) {
    return this.roles.get(id) ?? 'default'
  }
  mayJoin(id: string) {
    return !this.banned.has(id) && (!this.locked || this.known.has(id))
  }
  admit(id: string) {
    if (!validUser(id) || !this.mayJoin(id)) return false
    if (this.known.size >= 256 && !this.known.has(id)) return false
    this.known.add(id)
    return true
  }
  set(id: string, role: Access) {
    if (!this.known.has(id) || this.banned.has(id)) return
    this.grants.delete(id)
    this.roles.set(id, role)
  }
  setEveryone(on: boolean) {
    this.everyone = on
    this.grants.clear()
  }
  grant(id: string) {
    if (!this.known.has(id) || this.banned.has(id)) return
    const role = this.role(id)
    if (role === 'watch' || (role === 'default' && !this.everyone)) return
    if (!this.grants.has(id)) this.grants.set(id, token())
    return this.grants.get(id)
  }
  remove(id: string, ban?: string) {
    this.roles.delete(id)
    this.known.delete(id)
    this.grants.delete(id)
    if (ban) this.banned.set(id, ban)
  }
}
