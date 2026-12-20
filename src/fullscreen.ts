const IDLE_MS = 3000

export function fullscreenPlayer(stage: HTMLElement, video: HTMLVideoElement) {
  const controls = document.getElementById('controls')!
  const settings = document.getElementById('tuning')!
  const button = document.getElementById('full')!
  const pointers = new Set<number>()
  let timer = 0
  let keyboard = false

  function active() {
    return document.fullscreenElement === stage || stage.classList.contains('expanded')
  }

  function canHide() {
    return (
      active() &&
      !video.paused &&
      !video.ended &&
      settings.hidden &&
      !pointers.size &&
      !(keyboard && controls.contains(document.activeElement))
    )
  }

  function reveal() {
    window.clearTimeout(timer)
    stage.classList.remove('controls-idle')
    if (canHide())
      timer = window.setTimeout(() => {
        if (canHide()) stage.classList.add('controls-idle')
      }, IDLE_MS)
  }

  function changed() {
    pointers.clear()
    keyboard = false
    const title = active() ? 'Exit fullscreen' : 'Fullscreen'
    button.title = title
    button.setAttribute('aria-label', title)
    reveal()
  }

  function exit() {
    stage.classList.remove('expanded')
    if (document.fullscreenElement === stage) void document.exitFullscreen()
    changed()
  }

  button.onclick = async () => {
    if (active()) {
      exit()
      return
    }
    if (stage.requestFullscreen && document.fullscreenEnabled) {
      try {
        await stage.requestFullscreen()
        return
      } catch {
        // The browser can deny fullscreen even if it advertises support.
      }
    }
    stage.classList.add('expanded')
    changed()
  }
  video.ondblclick = () => button.click()
  document.addEventListener('fullscreenchange', changed)

  // A tap can leave a button focused indefinitely. Only retain the bar for
  // keyboard focus or while a pointer is still held (including a slider drag).
  stage.addEventListener('pointerdown', (event) => {
    if (!active()) return
    keyboard = false
    pointers.add(event.pointerId)
    reveal()
  })
  for (const event of ['pointerup', 'pointercancel'] as const) {
    window.addEventListener(event, (e) => {
      if (pointers.delete(e.pointerId)) reveal()
    })
  }
  window.addEventListener('blur', () => {
    pointers.clear()
    reveal()
  })
  for (const event of ['pointermove', 'click', 'input', 'focusin']) {
    stage.addEventListener(event, () => {
      if (active()) reveal()
    })
  }
  // A control that was tapped loses focus when visibility becomes hidden.
  // That browser-generated blur must not restart the inactivity timer.
  stage.addEventListener('focusout', () => {
    if (active() && keyboard && !stage.classList.contains('controls-idle')) reveal()
  })
  document.addEventListener('keydown', (event) => {
    if (!active()) return
    if (
      event.key === 'Escape' &&
      stage.classList.contains('expanded') &&
      !document.querySelector('dialog[open]')
    ) {
      exit()
      return
    }
    keyboard = true
    reveal()
  })
  for (const event of ['playing', 'pause', 'ended', 'emptied'])
    video.addEventListener(event, reveal)
  return { exit }
}
