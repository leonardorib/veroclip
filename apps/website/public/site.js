// VeroClip website. Everything here is an enhancement: without it the page shows a still
// frame of each demo, the 20-hour cost and the full tables. User-facing words live in the HTML
// (both languages), so this file holds no strings of its own.

const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches
const lang = document.documentElement.lang || 'en'

/* ---------- Captions: word-by-word playback, paged like the app's templates ---------- */

// Words per caption page, from packages/captions/src/templates.ts.
const WORDS_PER_PAGE = { karaoke: 5, pop: 3, 'one-word': 1, boxed: 5, clean: 12 }
const LINGER = 0.35

function toPages(text, perPage) {
  const pages = []
  let page = []
  for (const word of text.split(/\s+/)) {
    page.push(word)
    if (page.length >= perPage || /[.?!]$/.test(word)) {
      pages.push(page)
      page = []
    }
  }
  if (page.length) pages.push(page)
  return pages
}

function wordSeconds(word) {
  return Math.max(0.24, 0.16 + 0.045 * word.replace(/[^\p{L}]/gu, '').length)
}

/** Plays a demo's segments in its .cap, switching data-shot as it goes. */
function captionPlayer(root) {
  const cap = root.querySelector('.cap')
  const data = root.querySelector('.demo-data')
  if (!cap || !data) return null
  const segments = JSON.parse(data.textContent)
  const bar = root.querySelector('.bar')
  let steps = []
  let index = 0
  let timer = 0
  let shownPage = null
  let current = null
  let startedAt = 0

  function build() {
    const perPage = WORDS_PER_PAGE[root.dataset.template] ?? 5
    steps = []
    for (const segment of segments) {
      for (const page of toPages(segment.text, perPage)) {
        page.forEach((word, i) => {
          const last = i === page.length - 1
          steps.push({
            shot: segment.shot,
            page,
            word: i,
            seconds: wordSeconds(word) + (last ? LINGER : 0),
          })
        })
      }
    }
    const total = steps.reduce((sum, s) => sum + s.seconds, 0)
    let at = 0
    for (const step of steps) {
      step.at = at
      step.start = at / total
      at += step.seconds
    }
    index = 0
    shownPage = null
  }

  function show(step) {
    if (root.dataset.shot !== step.shot) root.dataset.shot = step.shot
    if (shownPage !== step.page) {
      const line = document.createElement('span')
      line.className = 'line'
      step.page.forEach((word, i) => {
        if (i) line.append(' ')
        const span = document.createElement('span')
        span.className = 'w'
        span.textContent = word
        line.append(span)
      })
      cap.replaceChildren(line)
      shownPage = step.page
    }
    cap.querySelectorAll('.w').forEach((span, i) => {
      span.classList.toggle('on', i === step.word)
    })
    if (bar) bar.style.setProperty('--progress', `${(step.start * 100).toFixed(1)}%`)
  }

  function tick() {
    const step = steps[index]
    show(step)
    current = step
    startedAt = performance.now()
    index = (index + 1) % steps.length
    timer = window.setTimeout(tick, step.seconds * 1000)
  }

  build()
  return {
    play() {
      if (!timer && !reduceMotion) tick()
    },
    stop() {
      window.clearTimeout(timer)
      timer = 0
    },
    restart() {
      this.stop()
      build()
      if (reduceMotion) show(steps[0])
      else this.play()
    },
    get playing() {
      return timer !== 0
    },
    /** Seconds into the loop, for the timecode. */
    get position() {
      if (!current) return 0
      const into = Math.min((performance.now() - startedAt) / 1000, current.seconds)
      return current.at + into
    },
  }
}

/** Runs a player only while its element is on screen and the tab is visible. */
function playWhenVisible(element, player) {
  let onScreen = false
  const update = () => {
    if (onScreen && !document.hidden) player.play()
    else player.stop()
  }
  new IntersectionObserver(
    (entries) => {
      onScreen = entries.some((e) => e.isIntersecting)
      update()
    },
    { threshold: 0.25 },
  ).observe(element)
  document.addEventListener('visibilitychange', update)
}

/** The hero's source timecode, following the clip as it plays and loops. */
function timecode(element, player) {
  const fps = 25
  const start = (41 * 60 + 12) * fps + 8
  const pad = (n) => String(n).padStart(2, '0')
  function frame() {
    if (player.playing) {
      const f = start + Math.floor(player.position * fps)
      const s = Math.floor(f / fps)
      element.textContent = `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}:${pad(f % fps)}`
    }
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
}

const demo = document.querySelector('.demo')
if (demo) {
  const player = captionPlayer(demo)
  if (player) {
    playWhenVisible(demo, player)
    const tc = demo.querySelector('.chip-tc')
    if (tc && !reduceMotion) timecode(tc, player)
  }
}

const styles = document.querySelector('.styles')
if (styles) {
  const player = captionPlayer(styles)
  const buttons = styles.querySelectorAll('[data-pick]')
  for (const button of buttons) {
    button.addEventListener('click', () => {
      styles.dataset.template = button.dataset.pick
      for (const b of buttons) b.setAttribute('aria-pressed', String(b === button))
      player?.restart()
    })
  }
  if (player) playWhenVisible(styles, player)
}

/* ---------- The headline: a caption sweep, once ---------- */

const title = document.querySelector('.hero h1')
if (title) {
  const words = []
  const walker = document.createTreeWalker(title, NodeFilter.SHOW_TEXT)
  const nodes = []
  while (walker.nextNode()) nodes.push(walker.currentNode)
  for (const node of nodes) {
    const parts = node.textContent.split(/(\s+)/)
    const fragment = document.createDocumentFragment()
    for (const part of parts) {
      if (!part) continue
      // Spaces and stray punctuation (the period after the <mark>) aren't words to light up.
      if (!/[\p{L}\p{N}]/u.test(part)) {
        fragment.append(part)
        continue
      }
      const span = document.createElement('span')
      span.className = 'hw'
      span.textContent = part
      words.push(span)
      fragment.append(span)
    }
    node.replaceWith(fragment)
  }
  if (reduceMotion) {
    title.classList.add('swept')
  } else {
    title.classList.add('sweeping')
    let i = 0
    const step = () => {
      words[i - 1]?.classList.remove('on')
      if (i === words.length) {
        title.classList.remove('sweeping')
        title.classList.add('swept')
        return
      }
      words[i].classList.add('on')
      // Spoken pace, the same timing as the demo's captions.
      window.setTimeout(step, wordSeconds(words[i].textContent) * 1000)
      i += 1
    }
    window.setTimeout(step, 350)
  }
}

/* ---------- Trim by reading ---------- */

for (const trim of document.querySelectorAll('[data-trim]')) {
  const out = trim.querySelector('[data-len]')
  const sentences = trim.querySelectorAll('.s')
  const update = () => {
    let seconds = 0
    for (const s of sentences) {
      if (s.getAttribute('aria-pressed') === 'true') seconds += Number(s.dataset.dur)
    }
    const whole = Math.round(seconds)
    out.textContent = `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`
  }
  for (const s of sentences) {
    s.addEventListener('click', () => {
      s.setAttribute('aria-pressed', String(s.getAttribute('aria-pressed') !== 'true'))
      update()
    })
  }
}

/* ---------- What a month of clips costs ---------- */

const cost = document.querySelector('[data-cost]')
if (cost) {
  const money = (value, decimals) =>
    new Intl.NumberFormat(lang, {
      style: 'currency',
      currency: 'USD',
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    }).format(value)
  const cents = (value) => (Number.isInteger(value) ? 0 : 2)
  const buttons = cost.querySelectorAll('.hours [data-h]')
  const select = (hours) => {
    const row = cost.querySelector(`tr[data-h="${hours}"]`)
    if (!row) return
    const v = {
      opus: Number(row.dataset.opus),
      klap: Number(row.dataset.klap),
      vero: Number(row.dataset.vero),
      local: Number(row.dataset.local),
    }
    const max = Math.max(...Object.values(v))
    for (const [key, value] of Object.entries(v)) {
      const label = cost.querySelector(`[data-v="${key}"]`)
      label.textContent = money(value, cents(value))
      label.closest('li').style.setProperty('--w', `${((value / max) * 100).toFixed(2)}%`)
    }
    const cells = row.querySelectorAll('td')
    cost.querySelector('[data-note="opus"]').textContent =
      cells[2].querySelector('small').textContent
    cost.querySelector('[data-note="klap"]').textContent =
      cells[3].querySelector('small').textContent
    cost.querySelector('[data-year-out]').textContent = cost.dataset.year
      .replace('{h}', String(hours))
      .replace('{opus}', money(v.opus * 12, 0))
      .replace('{klap}', money(v.klap * 12, 0))
      .replace('{vero}', money(Math.round(v.vero * 12), 0))
    for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.h === String(hours)))
  }
  for (const b of buttons) b.addEventListener('click', () => select(b.dataset.h))
}

// Language picker: a <details>, closed again by a click outside, Escape or tabbing away.
const picker = document.querySelector('details.lang')
if (picker) {
  const summary = picker.querySelector('summary')
  document.addEventListener('click', (event) => {
    if (picker.open && !picker.contains(event.target)) picker.open = false
  })
  picker.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || !picker.open) return
    picker.open = false
    summary.focus()
  })
  picker.addEventListener('focusout', (event) => {
    if (picker.open && event.relatedTarget && !picker.contains(event.relatedTarget))
      picker.open = false
  })
}
