import { $, field, tag } from './dom'
import { avatars, validAvatar } from './room-options'
import { clean, record } from './protocol'

const key = 'wp:profile:1'
const names = [
  'Initial',
  'Fox',
  'Panda',
  'Tiger',
  'Frog',
  'Octopus',
  'Whale',
  'Penguin',
  'Owl',
  'Rocket',
  'Moon',
  'Popcorn',
  'Movie',
]
export function profile() {
  const input = field('name')
  const remember = field('rememberMe')
  const grid = $('avatars')
  let index = 0
  function select(value: number) {
    index = value
    Array.from(grid.children).forEach((el, i) =>
      el.setAttribute('aria-pressed', String(i === value)),
    )
    $('avatarButton').textContent =
      avatars[value] || Array.from(input.value.trim())[0]?.toUpperCase() || '＋'
    $('avatarButton').title = 'Choose profile picture · ' + names[value]
    $('avatarButton').dataset.portrait = String(value)
  }
  function save() {
    try {
      if (remember.checked && clean(input.value))
        localStorage.setItem(key, JSON.stringify({ name: clean(input.value), avatar: index }))
      else localStorage.removeItem(key)
    } catch {
      remember.checked = false
    }
  }
  for (const [i, value] of avatars.entries()) {
    const b = tag('button', value || 'Aa') as HTMLButtonElement
    b.type = 'button'
    b.title = names[i]
    b.setAttribute('aria-label', names[i])
    b.dataset.portrait = String(i)
    b.onclick = () => {
      select(i)
      grid.hidden = true
      $('avatarButton').setAttribute('aria-expanded', 'false')
      if (remember.checked) save()
      input.focus()
    }
    grid.append(b)
  }
  $('avatarButton').onclick = () => {
    grid.hidden = !grid.hidden
    $('avatarButton').setAttribute('aria-expanded', String(!grid.hidden))
  }
  input.addEventListener('input', () => {
    if (!index) select(0)
  })
  remember.onchange = save
  function reset() {
    grid.hidden = true
    $('avatarButton').setAttribute('aria-expanded', 'false')
    remember.checked = false
    input.value = ''
    select(0)
    try {
      const data: unknown = JSON.parse(localStorage.getItem(key) ?? 'null')
      if (
        record(data) &&
        typeof data.name === 'string' &&
        clean(data.name) &&
        data.name.length <= 32 &&
        validAvatar(data.avatar)
      ) {
        input.value = clean(data.name)
        remember.checked = true
        select(data.avatar)
      }
    } catch {
      /* Profiles are optional when site storage is disabled. */
    }
  }
  reset()
  return {
    reset,
    submit() {
      save()
      return index
    },
  }
}
