// Orbit API appearance manager. Loaded as a classic script in <head> so the saved
// or system theme is applied before the first paint (no dark/light flash).
(function () {
  var KEY = 'orbit.appearance'
  var COLORS = { dark: '#040509', light: '#f6f8fc' }
  var root = document.documentElement
  var media = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null
  var listeners = new Set()

  function preference() {
    try {
      var stored = localStorage.getItem(KEY)
      if (stored === 'light' || stored === 'dark') return stored
    } catch (error) {
      // Storage can be unavailable (private mode or blocked cookies); follow the system instead.
    }
    return 'system'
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

  // 'system' removes the saved choice so the site follows the operating system again.
  function choose(value) {
    try {
      if (value === 'light' || value === 'dark') localStorage.setItem(KEY, value)
      else localStorage.removeItem(KEY)
    } catch (error) {
      // The choice still applies for this page view even when it cannot be persisted.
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
