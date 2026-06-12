import type { PageContext, PickedContext } from '@browser-agent/shared'

declare global {
  interface Window {
    __browserAgentPickerInstalled?: boolean
  }
}

let active = false
let overlay: HTMLDivElement | null = null
let legend: HTMLDivElement | null = null
let legendTitle: HTMLDivElement | null = null
let lastTarget: Element | null = null

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === 'AI_HOOKS_REQUEST') {
    void sendAiHooksPageRequest(message.payload)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) }))
    return true
  }
  if (message?.type === 'collect-page-context') {
    sendResponse(collectPageContext(message.pickedContexts ?? []))
    return true
  }
  if (message?.type === 'BA_PICK_TOGGLE') {
    if (active) deactivate()
    else activate()
    sendResponse({ ok: true, active })
    return true
  }
  if (message?.type === 'BA_PICK_MODE') {
    void runForwardedMode(String(message.key ?? '')).then(() => sendResponse({ ok: true, active }))
    return true
  }
  return false
})

function sendAiHooksPageRequest(payload: unknown): Promise<{ ok: boolean; data?: unknown; error?: string }> {
  const requestId = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`

  return new Promise((resolve) => {
    const timeout = window.setTimeout(() => {
      window.removeEventListener('message', onMessage)
      resolve({ ok: false, error: 'AI Hooks request timed out' })
    }, 1000)

    function onMessage(event: MessageEvent) {
      if (event.source !== window || event.data?.source !== 'ai-hooks-page' || event.data?.requestId !== requestId) {
        return
      }

      window.clearTimeout(timeout)
      window.removeEventListener('message', onMessage)
      resolve({
        ok: Boolean(event.data.ok),
        data: event.data.data,
        error: typeof event.data.error === 'string' ? event.data.error : undefined,
      })
    }

    window.addEventListener('message', onMessage)
    window.postMessage(
      {
        source: 'ai-hooks-extension',
        requestId,
        ...(payload && typeof payload === 'object' ? payload : {}),
      },
      window.location.origin,
    )
  })
}

function collectPageContext(pickedContexts: PickedContext[]): PageContext {
  const selection = window.getSelection()?.toString().trim()
  return {
    url: location.href,
    title: document.title,
    selectedText: selection || undefined,
    viewport: { width: window.innerWidth, height: window.innerHeight },
    focusedElement: summarizeElement(document.activeElement),
    pickedContexts,
  }
}

function activate() {
  if (active) return
  active = true
  ensureUI()
  document.documentElement.classList.add('ba-picker-active')
  document.addEventListener('mousemove', onMouseMove, true)
  document.addEventListener('click', onClick, true)
  document.addEventListener('auxclick', swallow, true)
  document.addEventListener('contextmenu', swallow, true)
  document.addEventListener('keydown', onKey, true)
  window.addEventListener('scroll', reposition, true)
  window.addEventListener('resize', reposition, true)
  showToast('Pick context: click/html, b bare, t text, s styles, p selector, c console, n network, i screenshot')
}

function deactivate() {
  if (!active) return
  active = false
  lastTarget = null
  document.documentElement.classList.remove('ba-picker-active')
  document.removeEventListener('mousemove', onMouseMove, true)
  document.removeEventListener('click', onClick, true)
  document.removeEventListener('auxclick', swallow, true)
  document.removeEventListener('contextmenu', swallow, true)
  document.removeEventListener('keydown', onKey, true)
  window.removeEventListener('scroll', reposition, true)
  window.removeEventListener('resize', reposition, true)
  overlay?.remove()
  legend?.remove()
  overlay = null
  legend = null
  legendTitle = null
}

function ensureUI() {
  if (!overlay) {
    overlay = document.createElement('div')
    overlay.className = 'ba-picker-overlay'
    overlay.style.display = 'none'
    document.documentElement.appendChild(overlay)
  }
  if (!legend) {
    legend = document.createElement('div')
    legend.className = 'ba-picker-legend'
    legend.style.display = 'none'
    legend.innerHTML = `
      <div class="ba-picker-title">-</div>
      <div class="ba-picker-row"><span class="ba-picker-key">click / h</span><span>html</span></div>
      <div class="ba-picker-row"><span class="ba-picker-key">b</span><span>bare html</span></div>
      <div class="ba-picker-row"><span class="ba-picker-key">t</span><span>text</span></div>
      <div class="ba-picker-row"><span class="ba-picker-key">s</span><span>styles</span></div>
      <div class="ba-picker-row"><span class="ba-picker-key">p</span><span>selector</span></div>
      <div class="ba-picker-row"><span class="ba-picker-key">c</span><span>console</span></div>
      <div class="ba-picker-row"><span class="ba-picker-key">n</span><span>network</span></div>
      <div class="ba-picker-row"><span class="ba-picker-key">i</span><span>screenshot</span></div>
      <div class="ba-picker-row"><span class="ba-picker-key">esc</span><span>cancel</span></div>
    `
    document.documentElement.appendChild(legend)
    legendTitle = legend.querySelector('.ba-picker-title')
  }
}

function onMouseMove(event: MouseEvent) {
  if (!active) return
  const element = document.elementFromPoint(event.clientX, event.clientY)
  if (!element || element === lastTarget || isPickerUi(element)) return
  lastTarget = element
  positionOverlay(element)
}

async function onClick(event: MouseEvent) {
  if (!active) return
  event.preventDefault()
  event.stopPropagation()
  event.stopImmediatePropagation()
  let key = 'h'
  if (event.shiftKey) key = 't'
  else if (event.ctrlKey || event.metaKey) key = 'b'
  else if (event.altKey) key = 'c'
  await runMode(key)
}

async function onKey(event: KeyboardEvent) {
  if (!active) return
  if (event.key === 'Escape') {
    event.preventDefault()
    deactivate()
    showToast('Picker cancelled')
    return
  }
  if (event.ctrlKey || event.metaKey || event.altKey) return
  const key = event.key.toLowerCase()
  if (!['h', 'b', 't', 's', 'p', 'c', 'n', 'i'].includes(key)) return
  event.preventDefault()
  event.stopPropagation()
  await runMode(key)
}

async function runForwardedMode(key: string) {
  if (!active) return
  if (key === 'Escape') {
    deactivate()
    showToast('Picker cancelled')
    return
  }
  const normalized = key.toLowerCase()
  if (!['h', 'b', 't', 's', 'p', 'c', 'n', 'i'].includes(normalized)) return
  await runMode(normalized)
}

function swallow(event: Event) {
  if (!active) return
  event.preventDefault()
  event.stopPropagation()
  event.stopImmediatePropagation()
}

async function runMode(key: string) {
  const element = lastTarget as HTMLElement | null
  if (['h', 'b', 't', 's', 'p', 'i'].includes(key) && !element) {
    showToast('Hover an element first')
    return
  }
  let kind: PickedContext['kind']
  let content = ''
  if (key === 'h' && element) {
    kind = 'html'
    content = element.outerHTML || ''
  } else if (key === 'b' && element) {
    kind = 'html-bare'
    content = stripAttributes(element)
  } else if (key === 't' && element) {
    kind = 'text'
    content = (element.innerText || element.textContent || '').trim()
  } else if (key === 's' && element) {
    kind = 'styles'
    content = computedStylesText(element)
  } else if (key === 'p' && element) {
    kind = 'selector'
    content = selectorPathText(element)
  } else if (key === 'c') {
    kind = 'console'
    content = formatLogs(await getConsoleLogs())
  } else if (key === 'i' && element) {
    const screenshot = await captureElementScreenshot(element)
    if (!screenshot) return
    kind = 'screenshot'
    content = screenshot.content
    const label = elementLabel(element)
    const item: PickedContext = {
      id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
      kind,
      label,
      content,
      dataUrl: screenshot.dataUrl,
      bounds: screenshot.bounds,
      url: location.href,
      title: document.title,
      createdAt: new Date().toISOString(),
    }
    deactivate()
    await chrome.runtime.sendMessage({ type: 'BA_CONTEXT_PICKED', item })
    showToast('Attached screenshot context')
    return
  } else {
    kind = 'network'
    content = getNetworkLog()
  }
  const label = element ? elementLabel(element) : kind
  const item: PickedContext = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`,
    kind,
    label,
    content,
    url: location.href,
    title: document.title,
    createdAt: new Date().toISOString(),
  }
  deactivate()
  await chrome.runtime.sendMessage({ type: 'BA_CONTEXT_PICKED', item })
  showToast(`Attached ${kind} context`)
}

async function captureElementScreenshot(element: HTMLElement): Promise<{ dataUrl: string; content: string; bounds: NonNullable<PickedContext['bounds']> } | null> {
  const rect = element.getBoundingClientRect()
  if (rect.width < 1 || rect.height < 1) {
    showToast('Element has zero size')
    return null
  }
  const prevOverlay = overlay?.style.display
  const prevLegend = legend?.style.display
  if (overlay) overlay.style.display = 'none'
  if (legend) legend.style.display = 'none'
  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
  const capture = await captureVisibleTab()
  if (overlay) overlay.style.display = prevOverlay || 'block'
  if (legend) legend.style.display = prevLegend || ''
  if (!capture) {
    showToast('Screenshot capture failed')
    return null
  }
  const dpr = window.devicePixelRatio || 1
  const dataUrl = await cropDataUrl(capture, rect, dpr)
  const bounds = {
    x: Math.round(rect.left),
    y: Math.round(rect.top),
    width: Math.round(rect.width),
    height: Math.round(rect.height),
    dpr,
  }
  return {
    dataUrl,
    bounds,
    content: [
      `screenshot of ${selectorPathText(element)}`,
      `bounds: ${bounds.width}x${bounds.height} @ (${bounds.x},${bounds.y})`,
      'file: (saved by Browser Agent server when sent)',
    ].join('\n'),
  }
}

function captureVisibleTab(): Promise<string | null> {
  return new Promise((resolve) => {
    const id = Math.random().toString(36).slice(2)
    const timer = setTimeout(() => {
      chrome.runtime.onMessage.removeListener(onMessage)
      resolve(null)
    }, 1500)
    function onMessage(message: { type?: string; id?: string; dataUrl?: string; error?: string }) {
      if (message.type !== 'BA_CAPTURE_RESULT' || message.id !== id) return false
      clearTimeout(timer)
      chrome.runtime.onMessage.removeListener(onMessage)
      resolve(message.dataUrl ?? null)
      return false
    }
    chrome.runtime.onMessage.addListener(onMessage)
    void chrome.runtime.sendMessage({ type: 'BA_CAPTURE_VISIBLE', id })
  })
}

function cropDataUrl(dataUrl: string, rect: DOMRect, dpr: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    img.onload = () => {
      const width = Math.max(1, Math.round(rect.width * dpr))
      const height = Math.max(1, Math.round(rect.height * dpr))
      const sx = Math.max(0, Math.round(rect.left * dpr))
      const sy = Math.max(0, Math.round(rect.top * dpr))
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) {
        reject(new Error('Could not create canvas context'))
        return
      }
      ctx.drawImage(img, sx, sy, width, height, 0, 0, width, height)
      resolve(canvas.toDataURL('image/png'))
    }
    img.onerror = () => reject(new Error('Failed to load screenshot'))
    img.src = dataUrl
  })
}

function positionOverlay(element: Element) {
  if (!overlay || !legend) return
  const rect = element.getBoundingClientRect()
  overlay.style.display = 'block'
  overlay.style.top = `${rect.top}px`
  overlay.style.left = `${rect.left}px`
  overlay.style.width = `${rect.width}px`
  overlay.style.height = `${rect.height}px`
  if (legendTitle) legendTitle.textContent = `${elementLabel(element)} · ${Math.round(rect.width)}x${Math.round(rect.height)}`
  legend.style.display = 'block'
  const legendRect = legend.getBoundingClientRect()
  const top = rect.top > legendRect.height + 8 ? rect.top - legendRect.height - 6 : rect.bottom + 6
  legend.style.top = `${Math.max(4, Math.min(top, window.innerHeight - legendRect.height - 4))}px`
  legend.style.left = `${Math.max(4, Math.min(rect.left, window.innerWidth - legendRect.width - 4))}px`
}

function reposition() {
  if (active && lastTarget) positionOverlay(lastTarget)
}

function isPickerUi(element: Element) {
  return element.classList.contains('ba-picker-overlay') || element.classList.contains('ba-picker-legend') || Boolean(element.closest('.ba-picker-legend'))
}

function summarizeElement(element: Element | null): PageContext['focusedElement'] {
  if (!element || element === document.body || element === document.documentElement) return undefined
  const text = element.textContent?.trim().replace(/\s+/g, ' ').slice(0, 180)
  return {
    tagName: element.tagName.toLowerCase(),
    id: element.id || undefined,
    className: typeof element.className === 'string' ? element.className || undefined : undefined,
    text: text || undefined,
    selector: selectorPathText(element),
  }
}

function stripAttributes(element: Element): string {
  const clone = element.cloneNode(true) as Element
  const drop = (node: Element) => {
    for (const attr of [...node.attributes]) node.removeAttribute(attr.name)
  }
  drop(clone)
  for (const desc of clone.querySelectorAll('*')) drop(desc)
  return clone.outerHTML
}

function selectorPathText(element: Element): string {
  const chain: string[] = []
  let node: Element | null = element
  while (node && node.nodeType === Node.ELEMENT_NODE) {
    chain.unshift(formatSelectorSegment(node))
    if (node === document.documentElement) break
    node = node.parentElement
  }
  return chain.join(' > ')
}

function formatSelectorSegment(element: Element): string {
  let text = element.tagName.toLowerCase()
  if (element.id) text += `#${CSS.escape(element.id)}`
  const classes = [...element.classList].filter((name) => !name.startsWith('ba-picker-')).slice(0, 3)
  if (classes.length) text += `.${classes.map((name) => CSS.escape(name)).join('.')}`
  const parent = element.parentElement
  if (parent) {
    const same = [...parent.children].filter((child) => child.tagName === element.tagName)
    if (same.length > 1) text += `:nth-of-type(${same.indexOf(element) + 1})`
  }
  return text
}

function elementLabel(element: Element): string {
  const tag = element.tagName.toLowerCase()
  const id = element.id ? `#${element.id}` : ''
  const classes = [...element.classList].filter((name) => !name.startsWith('ba-picker-')).slice(0, 3)
  return `${tag}${id}${classes.length ? `.${classes.join('.')}` : ''}`
}

const STYLE_KEYS = ['display', 'position', 'width', 'height', 'margin', 'padding', 'border', 'border-radius', 'box-sizing', 'overflow', 'z-index', 'flex', 'flex-direction', 'justify-content', 'align-items', 'gap', 'grid-template-columns', 'font-family', 'font-size', 'font-weight', 'line-height', 'color', 'background-color', 'opacity', 'transform', 'transition', 'text-align', 'white-space', 'box-shadow']

function computedStylesText(element: Element): string {
  const styles = window.getComputedStyle(element)
  const rect = element.getBoundingClientRect()
  const lines = [`element: ${selectorPathText(element)}`, `bounds: ${Math.round(rect.width)}x${Math.round(rect.height)} @ (${Math.round(rect.left)},${Math.round(rect.top)})`, '']
  for (const key of STYLE_KEYS) lines.push(`${key}: ${styles.getPropertyValue(key)}`)
  return lines.join('\n')
}

function getNetworkLog(): string {
  const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
  const resources = performance.getEntriesByType('resource') as PerformanceResourceTiming[]
  const lines: string[] = []
  if (nav) lines.push(`[nav ${nav.responseStatus || '?'}] ${nav.name} (${Math.round(nav.duration)}ms)`)
  for (const entry of resources) {
    const status = entry.responseStatus ? `[${entry.responseStatus}] ` : ''
    lines.push(`${status}(${entry.initiatorType}) ${entry.name} ${Math.round(entry.duration)}ms`)
  }
  return lines.length ? lines.join('\n') : '(no network entries)'
}

function getConsoleLogs(): Promise<unknown[] | null> {
  return new Promise((resolve) => {
    const id = Math.random().toString(36).slice(2)
    const timer = setTimeout(() => {
      window.removeEventListener('message', onMessage)
      resolve(null)
    }, 500)
    function onMessage(event: MessageEvent) {
      if (event.source !== window) return
      const data = event.data as { ba?: string; id?: string; logs?: unknown[] } | undefined
      if (data?.ba !== 'console-data' || data.id !== id) return
      clearTimeout(timer)
      window.removeEventListener('message', onMessage)
      resolve(data.logs || [])
    }
    window.addEventListener('message', onMessage)
    window.postMessage({ ba: 'get-console', id }, '*')
  })
}

function formatLogs(logs: unknown[] | null): string {
  if (logs === null) return '(console hook not installed; reload the tab)'
  if (!logs.length) return '(no console output captured)'
  return logs.map((entry) => {
    const item = entry as { level?: string; t?: number; args?: string[] }
    const seconds = Math.floor((item.t || 0) / 1000)
    return `[${String(Math.floor(seconds / 60)).padStart(2, '0')}:${String(seconds % 60).padStart(2, '0')}] [${item.level || '?'}] ${(item.args || []).join(' ')}`
  }).join('\n')
}

function showToast(message: string) {
  const toast = document.createElement('div')
  toast.className = 'ba-picker-toast'
  toast.textContent = message
  document.documentElement.appendChild(toast)
  setTimeout(() => toast.remove(), 1800)
}

export {}
