// Stamps the saved theme on <html> before the first paint. It is a file of the same origin and not an inline script,
// because the gateway's Content-Security-Policy (script-src 'self') blocks inline scripts, and the policy is not widened.
// index.html loads it from <head> as a classic, blocking script, so it runs before the body is parsed.
// Storage can throw in a private window; then the system theme applies.
;(function () {
  try {
    var saved = localStorage.getItem('pbl.theme')
    if (saved === 'light' || saved === 'dark') document.documentElement.setAttribute('data-theme', saved)
  } catch (e) {}
})()
