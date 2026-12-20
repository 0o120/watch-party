// Chromium can expose the keyboard rectangle directly. Other mobile browsers
// resize or pan the visual viewport while keeping the layout viewport intact.
type KeyboardGeometry = EventTarget & {
  readonly boundingRect: DOMRectReadOnly
  overlaysContent: boolean
}

export function composer(input: HTMLTextAreaElement, send: (text: string) => boolean) {
  const form = input.form!
  const bar = document.getElementById('typeBar')!
  const slot = document.getElementById('composerSlot')!
  const picker = document.getElementById('picker')!
  const room = document.getElementById('room')!
  const stage = document.getElementById('stage')!
  const viewport = window.visualViewport
  const keyboard = (navigator as Navigator & { virtualKeyboard?: KeyboardGeometry }).virtualKeyboard
  let changedOverlay = false
  let fullHeight = innerHeight
  let width = innerWidth
  let frame = 0
  let composing = false
  let lineBreak = false
  let originalY = 0
  let stageHeight = 0

  function sizeDraft() {
    input.style.height = 'auto'
    input.style.height = input.scrollHeight + 'px'
  }

  function undock() {
    if (!slot.classList.contains('docked')) return
    slot.classList.remove('docked')
    slot.style.removeProperty('height')
    bar.removeAttribute('style')
    room.classList.remove('typing', 'tight')
    for (const key of ['--room-height', '--stage-height', '--picture-top', '--picture-height'])
      room.style.removeProperty(key)
    window.scrollTo({ top: originalY, behavior: 'instant' })
    sizeDraft()
  }

  function layout() {
    frame = 0
    const active = document.activeElement === input
    const rotated = width !== innerWidth
    if (rotated || !active) {
      width = innerWidth
      fullHeight = innerHeight
    }
    if (!active || (viewport && Math.abs(viewport.scale - 1) > 0.05)) {
      undock()
      return
    }
    const rect = keyboard?.boundingRect
    const top = viewport?.offsetTop ?? 0
    const visible = viewport?.height ?? innerHeight
    const keyboardY = rect?.height ? Math.min(rect.top, top + visible) : top + visible
    const space = keyboardY - top
    const narrow = innerWidth <= 760
    const shortened =
      Math.max(fullHeight, innerHeight) - space > 90 &&
      (narrow || navigator.maxTouchPoints > 0 || visible < innerHeight)
    if (space < 60 || (!rect?.height && !shortened)) {
      undock()
      return
    }

    // Keep the original slot in the thread, and move only the live composer.
    // Reparenting the focused field can close the keyboard and reset IME state.
    const box = slot.getBoundingClientRect()
    const left = narrow ? 0 : box.left
    const barWidth = narrow ? innerWidth : box.width
    const opening = !slot.classList.contains('docked')
    if (opening) {
      slot.style.height = box.height + 'px'
      slot.classList.add('docked')
      room.style.setProperty('--room-height', fullHeight + 'px')
      room.style.setProperty('--stage-height', stageHeight + 'px')
      room.classList.add('typing')
      // Some browsers scroll the whole document before dispatching resize.
      window.scrollTo({ top: originalY, behavior: 'instant' })
    }
    bar.style.setProperty('--bar-left', left + 'px')
    bar.style.setProperty('--bar-width', barWidth + 'px')
    bar.style.setProperty('--keyboard-y', keyboardY + 'px')
    bar.style.setProperty('--visible-height', space + 'px')
    if (opening || rotated) sizeDraft()
    const available = space - bar.offsetHeight
    // If the keyboard would obscure the player, fit the picture into the
    // remaining space without changing the positions of the chat or controls.
    const tight =
      narrow &&
      !!stage.querySelector('video[src]') &&
      available < stageHeight + 72 &&
      !document.fullscreenElement &&
      !stage.classList.contains('expanded')
    room.classList.toggle('tight', tight)
    room.style.setProperty('--picture-top', top + 'px')
    room.style.setProperty('--picture-height', Math.max(0, available) + 'px')
  }
  function schedule() {
    if (!frame) frame = requestAnimationFrame(layout)
  }
  input.addEventListener('focus', () => {
    originalY = window.scrollY
    stageHeight = stage.offsetHeight
    fullHeight = Math.max(fullHeight, innerHeight)
    if (keyboard && !keyboard.overlaysContent && navigator.maxTouchPoints > 0) {
      try {
        keyboard.overlaysContent = true
        changedOverlay = keyboard.overlaysContent
      } catch {
        /* The visual viewport remains available in embedded browsers. */
      }
    }
    schedule()
  })
  input.addEventListener('blur', () => {
    if (changedOverlay && keyboard) {
      try {
        keyboard.overlaysContent = false
      } catch {
        /* Restricted browsing context. */
      }
      changedOverlay = false
    }
    schedule()
  })
  window.addEventListener('resize', schedule)
  viewport?.addEventListener('resize', schedule)
  viewport?.addEventListener('scroll', schedule)
  keyboard?.addEventListener('geometrychange', schedule)
  new ResizeObserver(schedule).observe(bar)
  new MutationObserver(schedule).observe(stage.querySelector('video')!, {
    attributes: true,
    attributeFilter: ['src'],
  })
  const dismiss = document.getElementById('dismissKeyboard')!
  dismiss.onclick = () => {
    picker.hidden = true
    input.blur()
  }
  // Keep focus when sending more than one message or picking an emoji.
  bar.addEventListener('pointerdown', (e) => {
    if (document.activeElement === input && (e.target as Element).closest('button'))
      e.preventDefault()
  })
  input.addEventListener('compositionstart', () => {
    composing = true
  })
  input.addEventListener('compositionend', () => {
    composing = false
  })
  input.addEventListener('input', sizeDraft)
  input.addEventListener('keydown', (e) => {
    lineBreak = e.shiftKey && e.key === 'Enter'
    if (e.key === 'Escape') {
      input.blur()
      return
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !composing && e.keyCode !== 229) {
      e.preventDefault()
      form.requestSubmit()
    }
  })
  input.addEventListener('keyup', () => {
    lineBreak = false
  })
  input.addEventListener('beforeinput', (e) => {
    // Some software keyboards submit with beforeinput and no Enter keydown.
    if (
      (e as InputEvent).inputType === 'insertLineBreak' &&
      !composing &&
      !lineBreak &&
      e.cancelable
    ) {
      e.preventDefault()
      form.requestSubmit()
    }
  })
  form.onsubmit = (e) => {
    e.preventDefault()
    if (!composing && send(input.value)) input.value = ''
    picker.hidden = true
    input.focus({ preventScroll: true })
    sizeDraft()
  }
  return {
    insert(emoji: string) {
      if (
        input.value.length - input.selectionEnd + input.selectionStart + emoji.length <=
        input.maxLength
      ) {
        input.setRangeText(emoji, input.selectionStart, input.selectionEnd, 'end')
      }
      picker.hidden = true
      input.focus({ preventScroll: true })
      sizeDraft()
    },
    clear() {
      input.blur()
      composing = false
      lineBreak = false
      input.value = ''
      undock()
      input.style.removeProperty('height')
    },
  }
}
