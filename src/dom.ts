export const $ = <T extends HTMLElement = HTMLElement>(id: string) =>
  document.getElementById(id) as T
export const field = (id: string) => $<HTMLInputElement>(id)
export const show = (id: string, on = true) => ($(id).hidden = !on)
export function text(id: string, value: string) {
  if ($(id).textContent !== value) $(id).textContent = value
}
export function label(id: string, value: string) {
  $(id).setAttribute('aria-label', value)
  $(id).title = value
}
export function button(id: string, value: string) {
  $(id).querySelector('span')!.textContent = value
}
export function tag(name: string, content: string, style = '') {
  const el = document.createElement(name)
  el.textContent = content
  el.className = style
  return el
}
export function clock(t: number) {
  const s = Math.max(0, Math.floor(t || 0)),
    pad = (n: number) => String(n).padStart(2, '0')
  return (
    (s >= 3600 ? Math.floor(s / 3600) + ':' + pad(Math.floor(s / 60) % 60) : Math.floor(s / 60)) +
    ':' +
    pad(s % 60)
  )
}
