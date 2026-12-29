// Orbit API appearance manager. Loaded as a classic script in <head> so the saved
// choice or the dark default is applied before the first paint.
(function () {
  var KEY = 'orbit.appearance'
  var COLORS = { dark: '#040509', light: '#f6f8fc' }
  var root = document.documentElement
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null
  var listeners = new Set()
  var temporary = null

  function valid(value) {
    return value === 'light' || value === 'dark' || value === 'system'
  }

  function preference() {
    if (temporary) return temporary
    try {
      var stored = localStorage.getItem(KEY)
      if (valid(stored)) return stored
    } catch (error) {
      // Storage can be unavailable in a private browsing context.
    }
    return 'dark'
  }

  function resolve(pref) {
    if (pref === 'light' || pref === 'dark') return pref
    return media && media.matches ? 'dark' : 'light'
  }

  function apply() {
    var pref = preference()
    var theme = resolve(pref)
    root.dataset.theme = theme
    var meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute('content', COLORS[theme])
    for (var notify of listeners) {
      try { notify(theme, pref) } catch (error) { console.error(error) }
    }
    return theme
  }

  // An explicit 'system' choice must be distinguishable from a first visit.
  function choose(value) {
    if (!valid(value)) return apply()
    try {
      localStorage.setItem(KEY, value)
      temporary = null
    } catch (error) {
      temporary = value
    }
    return apply()
  }

  window.OrbitTheme = {
    key: KEY,
    theme: function () { return root.dataset.theme || resolve(preference()) },
    preference: preference,
    choose: choose,
    refresh: apply,
    onChange: function (listener) {
      listeners.add(listener)
      return function () { listeners.delete(listener) }
    }
  }

  if (media && media.addEventListener) media.addEventListener('change', apply)
  // Keep every open tab on the same appearance.
  window.addEventListener('storage', function (event) {
    if (event.key === KEY || event.key === null) apply()
  })
  window.addEventListener('pageshow', function (event) {
    if (event.persisted) apply()
  })

  apply()
})()
