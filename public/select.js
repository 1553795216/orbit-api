// Orbit Select：把原生 <select> 增强为统一风格的浮层下拉选择器。
// 原生 select 保留在 DOM 中（表单提交、FormData、读取 .value 均不受影响），
// 触发按钮、分组、厂商图标、搜索框与键盘导航由本模块和 select.css 负责。
import icons from './icons.js'

const CHEVRON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6.5 9.5 5.5 5.5 5.5-5.5"/></svg>'
const CHECK = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>'
const SEARCH_ICON = '<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.2-3.2"/></svg>'
const iconMarkup = name => `<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name] || ''}</svg>`
const LOGO_RE = /^\/[\w./-]+\.svg$/i
const SEARCH_THRESHOLD = 10

let pop, searchWrap, searchInput, listEl
let openState = null
let typeBuffer = ''
let typeTimer = 0

function ensurePop() {
  if (pop) return
  pop = document.createElement('div')
  pop.className = 'osel-pop'
  pop.id = 'osel-pop'
  pop.hidden = true
  pop.innerHTML = `<div class="osel-search" hidden>${SEARCH_ICON}<input type="text" autocomplete="off" spellcheck="false" aria-autocomplete="list" aria-controls="osel-listbox"></div><div class="osel-list" role="listbox" id="osel-listbox"></div>`
  searchWrap = pop.querySelector('.osel-search')
  searchInput = pop.querySelector('input')
  listEl = pop.querySelector('.osel-list')
  searchInput.addEventListener('input', () => {
    if (!openState) return
    openState.query = searchInput.value
    renderList()
    if (openState.shown.length) {
      const first = openState.shown.findIndex(item => !item.disabled)
      setActive(first < 0 ? 0 : first, false)
      listEl.scrollTop = 0
    } else {
      setActive(-1, false)
    }
    place()
  })
  pop.addEventListener('pointerdown', event => {
    if (event.target === searchInput) return
    event.preventDefault()
  })
  pop.addEventListener('pointermove', event => {
    if (!openState) return
    const el = event.target.closest?.('.osel-option')
    if (!el || el.classList.contains('is-disabled')) return
    const index = Number(el.dataset.index)
    if (index !== openState.active) setActive(index, false)
  })
  pop.addEventListener('click', event => {
    if (!openState) return
    const el = event.target.closest?.('.osel-option')
    if (!el) return
    const item = openState.shown[Number(el.dataset.index)]
    if (item && !item.disabled) choose(item)
  })
  document.body.appendChild(pop)
}

function readEntries(select) {
  const entries = []
  const read = option => ({
    value: option.value,
    label: (option.label || option.textContent || '').trim(),
    hint: option.dataset.hint || '',
    logo: LOGO_RE.test(option.dataset.logo || '') ? option.dataset.logo : '',
    disabled: option.disabled,
  })
  for (const child of select.children) {
    if (child.tagName === 'OPTGROUP') {
      const group = (child.label || '').trim()
      for (const option of child.children) {
        if (option.tagName === 'OPTION') entries.push({ group: group || null, item: read(option) })
      }
    } else if (child.tagName === 'OPTION') {
      entries.push({ group: null, item: read(child) })
    }
  }
  return entries
}

function renderList() {
  const { entries, query, select } = openState
  const selectedValue = select.value
  const q = query.trim().toLowerCase()
  const frag = document.createDocumentFragment()
  const shown = []
  let lastGroup = null
  for (const { group, item } of entries) {
    if (q && !(item.label + ' ' + item.hint + ' ' + item.value).toLowerCase().includes(q)) continue
    if (group && group !== lastGroup) {
      const head = document.createElement('div')
      head.className = 'osel-group'
      head.setAttribute('role', 'presentation')
      head.textContent = group
      frag.appendChild(head)
    }
    lastGroup = group
    const el = document.createElement('div')
    el.className = 'osel-option' + (item.disabled ? ' is-disabled' : '')
    el.id = 'osel-opt-' + shown.length
    el.dataset.index = String(shown.length)
    el.dataset.value = item.value
    el.setAttribute('role', 'option')
    el.setAttribute('aria-selected', String(item.value === selectedValue))
    if (item.disabled) el.setAttribute('aria-disabled', 'true')
    if (item.logo) {
      const tile = document.createElement('span')
      tile.className = 'osel-logo'
      const img = document.createElement('img')
      img.src = item.logo
      img.alt = ''
      tile.appendChild(img)
      el.appendChild(tile)
    }
    const text = document.createElement('span')
    text.className = 'osel-opt-text'
    const label = document.createElement('span')
    label.className = 'osel-opt-label'
    label.textContent = item.label
    text.appendChild(label)
    if (item.hint) {
      const hint = document.createElement('span')
      hint.className = 'osel-opt-hint'
      hint.textContent = item.hint
      text.appendChild(hint)
    }
    el.appendChild(text)
    const mark = document.createElement('span')
    mark.className = 'osel-check'
    mark.innerHTML = CHECK
    el.appendChild(mark)
    frag.appendChild(el)
    shown.push({ ...item, el })
  }
  listEl.replaceChildren(frag)
  if (!shown.length) {
    const empty = document.createElement('div')
    empty.className = 'osel-empty'
    empty.setAttribute('role', 'presentation')
    empty.textContent = '没有匹配的选项'
    listEl.appendChild(empty)
  }
  openState.shown = shown
  openState.active = -1
  listEl.scrollTop = 0
}

function setActive(index, scroll = true) {
  if (!openState) return
  const { shown, trigger } = openState
  for (const item of shown) item.el.classList.remove('is-active')
  if (index < 0 || index >= shown.length) {
    openState.active = -1
    trigger.removeAttribute('aria-activedescendant')
    if (searchInput) searchInput.removeAttribute('aria-activedescendant')
    return
  }
  openState.active = index
  const el = shown[index].el
  el.classList.add('is-active')
  trigger.setAttribute('aria-activedescendant', el.id)
  if (searchInput && !searchWrap.hidden) searchInput.setAttribute('aria-activedescendant', el.id)
  if (scroll) el.scrollIntoView({ block: 'nearest' })
}

function place() {
  if (!openState) return
  const { trigger } = openState
  const r = trigger.getBoundingClientRect()
  const vw = document.documentElement.clientWidth || window.innerWidth
  const vh = window.innerHeight
  const margin = 8
  const gap = 8
  pop.style.maxHeight = ''
  pop.style.minWidth = Math.min(Math.max(Math.round(r.width), 150), vw - margin * 2) + 'px'
  pop.style.left = '0px'
  pop.style.top = '0px'
  const box = pop.getBoundingClientRect()
  const natural = box.height
  const width = box.width
  const below = vh - r.bottom - margin - gap
  const above = r.top - margin - gap
  const up = below < Math.min(natural, 220) && above > below
  const limit = Math.max(120, Math.min(up ? above : below, 380))
  pop.style.maxHeight = limit + 'px'
  const height = Math.min(natural, limit)
  let left = r.left
  if (left + width > vw - margin) left = r.right - width
  left = Math.max(margin, Math.min(left, vw - margin - width))
  const top = up ? Math.max(margin, r.top - gap - height) : Math.min(vh - margin - height, r.bottom + gap)
  pop.dataset.up = String(up)
  pop.style.left = Math.round(left) + 'px'
  pop.style.top = Math.round(top) + 'px'
}

function labelText(select, trigger) {
  const aria = select.getAttribute('aria-label') || trigger.getAttribute('aria-label')
  if (aria) return aria
  if (trigger.id) {
    const label = document.querySelector(`label[for="${trigger.id}"]`)
    if (label) return label.textContent.trim()
  }
  const wrap = select.closest('label')
  if (wrap) {
    let text = ''
    for (const node of wrap.childNodes) {
      if (node.nodeType === 3) text += node.textContent
      else if (node.nodeType === 1 && !node.classList.contains('osel') && node.tagName !== 'SELECT') text += node.textContent
    }
    return text.trim()
  }
  return ''
}

function openSelect(select, start = 'selected') {
  if (!select || select.disabled) return
  const wrapper = select.closest('.osel')
  const trigger = wrapper?.querySelector('.osel-trigger')
  if (!trigger || !trigger.isConnected) return
  if (openState) closeSelect(false)
  ensurePop()
  const host = trigger.closest('dialog[open]') || document.body
  if (pop.parentNode !== host) host.appendChild(pop)
  openState = {
    select,
    wrapper,
    trigger,
    entries: readEntries(select),
    shown: [],
    active: -1,
    query: '',
    selectedValue: select.value,
  }
  typeBuffer = ''
  trigger.setAttribute('aria-expanded', 'true')
  wrapper.classList.add('is-open')
  const searchable = select.dataset.oselSearch !== 'false' && openState.entries.length > SEARCH_THRESHOLD
  openState.searchable = searchable
  searchWrap.hidden = !searchable
  searchInput.value = ''
  const name = labelText(select, trigger)
  searchInput.placeholder = name ? '搜索' + name.replace(/^选择/, '') : '搜索选项'
  searchInput.setAttribute('aria-label', searchInput.placeholder)
  renderList()
  pop.hidden = false
  const shown = openState.shown
  let index = -1
  if (start === 'last') {
    for (let i = shown.length - 1; i >= 0; i--) if (!shown[i].disabled) { index = i; break }
  } else if (start === 'first') {
    index = shown.findIndex(item => !item.disabled)
  } else {
    index = shown.findIndex(item => item.value === select.value)
    if (index < 0 || shown[index]?.disabled) index = shown.findIndex(item => !item.disabled)
  }
  place()
  setActive(index, true)
  pop.classList.remove('is-enter')
  void pop.offsetWidth
  pop.classList.add('is-enter')
  const focusTarget = searchable ? searchInput : trigger
  focusTarget.focus({ preventScroll: true })
}

function closeSelect(refocus) {
  if (!openState) return
  const { trigger, wrapper } = openState
  trigger.setAttribute('aria-expanded', 'false')
  trigger.removeAttribute('aria-activedescendant')
  if (searchInput) searchInput.removeAttribute('aria-activedescendant')
  wrapper.classList.remove('is-open')
  pop.hidden = true
  pop.classList.remove('is-enter')
  openState = null
  if (refocus && trigger.isConnected) trigger.focus({ preventScroll: true })
}

function choose(item) {
  if (!openState) return
  const { select, wrapper } = openState
  closeSelect(false)
  wrapper.classList.remove('is-invalid')
  if (select.value !== item.value) {
    select.value = item.value
    select.dispatchEvent(new Event('input', { bubbles: true }))
    select.dispatchEvent(new Event('change', { bubbles: true }))
  }
  syncSelect(select)
  const trigger = wrapper.querySelector('.osel-trigger')
  if (trigger && trigger.isConnected) trigger.focus({ preventScroll: true })
}

function syncSelect(select) {
  const wrapper = select.closest?.('.osel')
  if (!wrapper) return
  const trigger = wrapper.querySelector('.osel-trigger')
  if (!trigger) return
  const option = select.options[select.selectedIndex] || null
  const text = option ? (option.label || option.textContent || '').trim() : ''
  const labelEl = trigger.querySelector('.osel-value')
  if (labelEl && labelEl.textContent !== text) labelEl.textContent = text
  const lead = trigger.querySelector('.osel-lead')
  if (lead) {
    const logo = option?.dataset.logo || ''
    const iconName = select.dataset.oselIcon || ''
    const key = LOGO_RE.test(logo) ? 'logo:' + logo : iconName && icons[iconName] ? 'icon:' + iconName : ''
    if (lead.dataset.key !== key) {
      lead.dataset.key = key
      lead.replaceChildren()
      if (key.startsWith('logo:')) {
        const tile = document.createElement('span')
        tile.className = 'osel-logo'
        const img = document.createElement('img')
        img.src = key.slice(5)
        img.alt = ''
        tile.appendChild(img)
        lead.appendChild(tile)
      } else if (key.startsWith('icon:')) {
        lead.innerHTML = iconMarkup(key.slice(5))
      }
      lead.hidden = !key
    }
  }
  const disabled = !!select.disabled
  if (trigger.disabled !== disabled) trigger.disabled = disabled
  wrapper.classList.toggle('is-disabled', disabled)
  if (select.value) wrapper.classList.remove('is-invalid')
}

function moveActive(step) {
  if (!openState) return
  const { shown } = openState
  if (!shown.length) return
  let index = openState.active
  if (index < 0) index = step > 0 ? -1 : 0
  for (let k = 0; k < shown.length; k++) {
    index = (index + step + shown.length) % shown.length
    if (!shown[index].disabled) { setActive(index); return }
  }
}

function moveEdge(direction) {
  if (!openState) return
  const { shown } = openState
  if (!shown.length) return
  for (let k = 0; k < shown.length; k++) {
    const index = direction > 0 ? k : shown.length - 1 - k
    if (!shown[index].disabled) { setActive(index); return }
  }
}

function jumpTo(buffer) {
  if (!openState) return
  const { shown } = openState
  if (!shown.length) return
  const start = Math.max(openState.active, 0)
  for (let k = 0; k < shown.length; k++) {
    const index = (start + k) % shown.length
    if (shown[index].disabled) continue
    if (shown[index].label.toLowerCase().startsWith(buffer) || shown[index].value.toLowerCase().startsWith(buffer)) {
      setActive(index)
      return
    }
  }
}

function typeahead(char) {
  clearTimeout(typeTimer)
  typeBuffer += char.toLowerCase()
  typeTimer = setTimeout(() => { typeBuffer = '' }, 700)
  jumpTo(typeBuffer)
}

function moveFocus(from, back) {
  const scope = from.closest('dialog[open]') || document
  const nodes = [...scope.querySelectorAll('a[href],button,input,select,textarea,[tabindex]')].filter(el => {
    if (el.disabled || el.tabIndex < 0 || el.classList.contains('osel-native')) return false
    if (el.closest('[hidden]')) return false
    const rect = el.getBoundingClientRect()
    return rect.width > 0 || rect.height > 0
  })
  const index = nodes.indexOf(from)
  const next = nodes[index + (back ? -1 : 1)]
  if (next) next.focus()
}

function enhance(select) {
  if (select.dataset.oselReady || select.multiple || select.size > 1) return
  select.dataset.oselReady = '1'
  const required = select.required
  if (required) {
    select.removeAttribute('required')
    select.dataset.oselRequired = 'true'
  }
  const wrapper = document.createElement('span')
  wrapper.className = 'osel'
  select.parentNode.insertBefore(wrapper, select)
  const trigger = document.createElement('button')
  trigger.type = 'button'
  trigger.className = 'osel-trigger'
  if (select.id) trigger.id = select.id + '-trigger'
  trigger.setAttribute('aria-haspopup', 'listbox')
  trigger.setAttribute('aria-expanded', 'false')
  trigger.setAttribute('aria-controls', 'osel-listbox')
  const aria = select.getAttribute('aria-label')
  if (aria) trigger.setAttribute('aria-label', aria)
  if (required) trigger.setAttribute('aria-required', 'true')
  trigger.innerHTML = `<span class="osel-lead" aria-hidden="true" hidden></span><span class="osel-value"></span><span class="osel-chevron" aria-hidden="true">${CHEVRON}</span>`
  select.classList.add('osel-native')
  select.tabIndex = -1
  select.setAttribute('aria-hidden', 'true')
  wrapper.appendChild(trigger)
  wrapper.appendChild(select)
  if (select.id) {
    const label = document.querySelector(`label[for="${select.id}"]`)
    if (label && trigger.id) label.htmlFor = trigger.id
  } else if (!aria) {
    const label = select.closest('label')
    if (label) {
      let text = ''
      for (const node of label.childNodes) {
        if (node.nodeType === 3) text += node.textContent
        else if (node.nodeType === 1 && node !== wrapper && node.tagName !== 'SELECT') text += node.textContent
      }
      text = text.trim()
      if (text) trigger.setAttribute('aria-label', text)
    }
  }
  trigger.addEventListener('click', event => {
    event.preventDefault()
    if (openState && openState.trigger === trigger) closeSelect(true)
    else openSelect(select)
  })
  syncSelect(select)
}

function onOptionsChanged(select) {
  syncSelect(select)
  if (!openState || openState.select !== select) return
  const activeValue = openState.shown[openState.active]?.value
  openState.selectedValue = select.value
  openState.entries = readEntries(select)
  renderList()
  let index = openState.shown.findIndex(item => item.value === activeValue)
  if (index < 0) index = openState.shown.findIndex(item => item.value === select.value)
  if (index < 0 || openState.shown[index]?.disabled) index = openState.shown.findIndex(item => !item.disabled)
  place()
  setActive(index, true)
}

document.addEventListener('keydown', event => {
  if (openState) {
    const inTrigger = openState.trigger === event.target
    const inPop = pop && pop.contains(event.target)
    if (!inTrigger && !inPop) return
    const key = event.key
    if (key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      closeSelect(true)
      return
    }
    if (key === 'Tab') {
      event.preventDefault()
      const trigger = openState.trigger
      closeSelect(false)
      moveFocus(trigger, event.shiftKey)
      return
    }
    if (key === 'ArrowDown') { event.preventDefault(); moveActive(1); return }
    if (key === 'ArrowUp') { event.preventDefault(); moveActive(-1); return }
    const typing = searchInput && event.target === searchInput
    if (typing) {
      if (key === 'Enter') {
        event.preventDefault()
        const item = openState.shown[openState.active]
        if (item && !item.disabled) choose(item)
      }
      return
    }
    if (key === 'Home') { event.preventDefault(); moveEdge(1); return }
    if (key === 'End') { event.preventDefault(); moveEdge(-1); return }
    if (key === 'Enter' || key === ' ') {
      event.preventDefault()
      const item = openState.shown[openState.active]
      if (item && !item.disabled) choose(item)
      return
    }
    if (key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) typeahead(key)
    return
  }
  const trigger = event.target.closest?.('.osel-trigger')
  if (!trigger || trigger.disabled) return
  const select = trigger.closest('.osel')?.querySelector('select.osel-native')
  if (!select) return
  if (event.key === 'ArrowDown' || event.key === 'ArrowUp' || event.key === 'Enter' || event.key === ' ') {
    event.preventDefault()
    openSelect(select, event.key === 'ArrowUp' ? 'last' : 'selected')
    return
  }
  if (event.key === 'Home' || event.key === 'End') {
    event.preventDefault()
    openSelect(select, event.key === 'End' ? 'last' : 'first')
    return
  }
  if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
    event.preventDefault()
    const char = event.key
    openSelect(select)
    if (!openState) return
    if (!searchWrap.hidden) {
      searchInput.value = char
      searchInput.dispatchEvent(new Event('input'))
      searchInput.focus({ preventScroll: true })
    } else {
      typeBuffer = char.toLowerCase()
      clearTimeout(typeTimer)
      typeTimer = setTimeout(() => { typeBuffer = '' }, 700)
      jumpTo(typeBuffer)
    }
  }
}, true)

document.addEventListener('pointerdown', event => {
  if (!openState) return
  if (openState.trigger.contains(event.target) || (pop && pop.contains(event.target))) return
  closeSelect(false)
}, true)

document.addEventListener('submit', event => {
  const form = event.target
  if (!form || typeof form.querySelectorAll !== 'function') return
  const required = [...form.querySelectorAll('select.osel-native[data-osel-required]')]
  const invalid = required.find(select => !select.disabled && !select.value)
  if (!invalid) return
  event.preventDefault()
  event.stopImmediatePropagation()
  const wrapper = invalid.closest('.osel')
  if (wrapper) {
    wrapper.classList.remove('is-invalid')
    void wrapper.offsetWidth
    wrapper.classList.add('is-invalid')
    openSelect(invalid, 'first')
  }
}, true)

document.addEventListener('close', event => {
  if (openState && openState.trigger.closest('dialog') === event.target) closeSelect(false)
}, true)

window.addEventListener('resize', () => { if (openState) place() })
window.addEventListener('scroll', event => {
  if (!openState) return
  if (pop && pop.contains(event.target)) return
  place()
}, true)

const valueDescriptor = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')
if (valueDescriptor && valueDescriptor.set && !Object.prototype.hasOwnProperty.call(HTMLSelectElement.prototype, '__orbitSelect')) {
  Object.defineProperty(HTMLSelectElement.prototype, 'value', {
    configurable: true,
    enumerable: valueDescriptor.enumerable,
    get: valueDescriptor.get,
    set(value) {
      valueDescriptor.set.call(this, value)
      if (this.classList && this.classList.contains('osel-native')) syncSelect(this)
    },
  })
  Object.defineProperty(HTMLSelectElement.prototype, '__orbitSelect', { value: true })
}

const observer = new MutationObserver(mutations => {
  for (const mutation of mutations) {
    if (mutation.type !== 'childList') continue
    const source = mutation.target.nodeType === 1 ? mutation.target.closest?.('select.osel-native') : null
    if (source) { onOptionsChanged(source); continue }
    for (const node of mutation.addedNodes) {
      if (node.nodeType !== 1) continue
      if (node.matches?.('select:not([data-osel-ready])')) enhance(node)
      const nested = node.querySelectorAll?.('select:not([data-osel-ready])')
      if (nested && nested.length) nested.forEach(enhance)
    }
  }
  if (openState && !openState.select.isConnected) closeSelect(false)
})
observer.observe(document.documentElement, { childList: true, subtree: true })
if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => document.querySelectorAll('select:not([data-osel-ready])').forEach(enhance))
else document.querySelectorAll('select:not([data-osel-ready])').forEach(enhance)
