// Standalone shell prelude.
//
// The plugin prelude uses `require('react')`; the standalone page has React 18 UMD
// loaded before this bundle, so the shared fragments get the same two bindings
// from the globals instead. Every later fragment consumes `React` and `h` exactly
// as it does inside Orca.
const React = window.React
const ReactDOM = window.ReactDOM
const h = React.createElement

// One id per tab. It rides on every write and on the SSE query string, so the
// server can suppress this tab's own echo without suppressing other tabs.
const __NW_CLIENT_ID = (function () {
  try {
    return crypto.randomUUID()
  } catch (error) {
    return 'dn-' + Date.now().toString(36) + '-' + Math.random().toString(16).slice(2)
  }
})()

const __NW_STANDALONE = true
