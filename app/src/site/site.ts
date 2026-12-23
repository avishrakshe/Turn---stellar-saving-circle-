// The home page is plain HTML. This loads its fonts and styles, keeps the
// "How it works" ring in step with the text, and, unless the visitor asks for
// reduced motion, adds the entrances and scroll effects (Motion, MIT).
import '@fontsource-variable/hanken-grotesk/wght.css'
import '@fontsource-variable/geist-mono/wght.css'
import './site.css'
import { animate, inView, scroll, stagger } from 'motion'

const root = document.documentElement
const ease: [number, number, number, number] = [0.22, 1, 0.36, 1]

const one = (selector: string) => document.querySelector<HTMLElement>(selector)
const all = (selector: string, from: ParentNode = document) => [...from.querySelectorAll<HTMLElement>(selector)]

// The header turns into a frosted bar once the page scrolls.
const header = one('.top')
const onScroll = () => header?.classList.toggle('scrolled', scrollY > 8)
addEventListener('scroll', onScroll, { passive: true })
onScroll()

// How it works: the ring shows the step in the middle of the screen.
const orbit = one('.orbit')
const steps = all('.step')
for (const step of steps) {
  inView(
    step,
    () => {
      if (orbit && step.dataset.step) orbit.dataset.step = step.dataset.step
      for (const other of steps) other.classList.toggle('active', other === step)
    },
    { margin: '-45% 0px -45% 0px' },
  )
}

// The inline script in index.html adds "motion" only when motion is welcome.
if (root.classList.contains('motion')) {
  root.classList.add('motion-ready')

  // Entrance: the headline rises out of its lines, then the rest follows.
  animate('h1 .mask', { y: ['110%', '0%'] }, { duration: 0.9, delay: stagger(0.1), ease })
  animate('.hero .rise', { opacity: [0, 1], y: [18, 0] }, { duration: 0.7, delay: stagger(0.08, { startDelay: 0.3 }), ease })
  animate('.stage', { opacity: [0, 1], y: [40, 0] }, { duration: 1.1, delay: 0.2, ease })

  // The phone straightens and the seats turn as the hero scrolls away.
  const hero = one('.hero')
  const scene = one('.scene')
  if (hero && scene) {
    scroll((progress: number) => scene.style.setProperty('--p', progress.toFixed(3)), {
      target: hero,
      offset: ['start start', 'end start'],
    })
  }

  // The problem text lights up word by word as it is read.
  const fill = one('.fill-text')
  if (fill) {
    const walker = document.createTreeWalker(fill, NodeFilter.SHOW_TEXT)
    const texts: Text[] = []
    while (walker.nextNode()) texts.push(walker.currentNode as Text)
    for (const text of texts) {
      const pieces = document.createDocumentFragment()
      for (const part of text.data.split(/(\s+)/)) {
        if (!part) continue
        if (/^\s+$/.test(part)) {
          pieces.append(part)
        } else {
          const word = document.createElement('span')
          word.className = 'w'
          word.textContent = part
          pieces.append(word)
        }
      }
      text.replaceWith(pieces)
    }
    const words = all('.w', fill)
    let lit = -1
    scroll(
      (progress: number) => {
        const count = Math.round(progress * words.length)
        if (count === lit) return
        lit = count
        words.forEach((word, i) => word.classList.toggle('on', i < count))
      },
      { target: fill, offset: ['start 0.85', 'end 0.6'] },
    )
  }

  // Headings, cards and rows rise in once, the first time they are seen.
  inView('.reveal', (element) => void animate(element, { opacity: [0, 1], y: [26, 0] }, { duration: 0.8, ease }), { amount: 0.3 })

  inView(
    '.bento',
    (list) => void animate(all(':scope > li', list), { opacity: [0, 1], y: [40, 0] }, { duration: 0.8, delay: stagger(0.08), ease }),
    { amount: 0.15 },
  )

  // The walk-away split fills from left to right, and the numbers count up.
  inView(
    '.split',
    (split) =>
      void animate(
        all('.seg', split),
        { opacity: [0, 1], clipPath: ['inset(0 100% 0 0 round 1.1rem)', 'inset(0 0% 0 0 round 1.1rem)'] },
        { duration: 0.9, delay: stagger(0.18), ease },
      ),
    { amount: 0.6 },
  )
  inView(
    '.walk table',
    (table) => {
      for (const cell of all('[data-count]', table)) {
        const to = Number(cell.dataset.count)
        animate(0, to, { duration: 1.2, ease, onUpdate: (value) => (cell.textContent = String(Math.round(value))) })
      }
    },
    { amount: 0.5 },
  )

  inView('.monument', (word) => void animate(word, { opacity: [0, 1], y: ['30%', '0%'] }, { duration: 1.1, ease }), { amount: 0.2 })

  // The feature blocks tilt toward a mouse pointer, like slabs in 3D.
  if (matchMedia('(hover: hover) and (pointer: fine)').matches) {
    for (const tile of all('.tile')) {
      tile.addEventListener('pointermove', (event) => {
        const box = tile.getBoundingClientRect()
        const x = (event.clientX - box.left) / box.width - 0.5
        const y = (event.clientY - box.top) / box.height - 0.5
        tile.style.setProperty('--ry', `${(x * 8).toFixed(2)}deg`)
        tile.style.setProperty('--rx', `${(-y * 8).toFixed(2)}deg`)
      })
      tile.addEventListener('pointerleave', () => {
        tile.style.setProperty('--rx', '0deg')
        tile.style.setProperty('--ry', '0deg')
      })
    }
  }
}
