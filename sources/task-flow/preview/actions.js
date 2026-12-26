/* Preview-only helpers: open the settings / watchdog drawer, the create-todo modal (view D) or click
   a card's「完成收尾」so the v0.11.0 automatic closeout / safety-redline toast can be reviewed at a
   stable URL. Injected by preview/server.mjs. */
;(function () {
  const params = new URLSearchParams(location.search)
  const open = params.get('open')
  const scenario = params.get('scenario') ?? 'default'
  if (!open) return

  function waitFor(find, timeoutMs, done) {
    const started = Date.now()
    const tick = function () {
      const found = find()
      if (found) return done(found)
      if (Date.now() - started > timeoutMs) return
      setTimeout(tick, 50)
    }
    tick()
  }

  /* Contract probe: exercise a new endpoint and dump its raw JSON in a fixed overlay, so the T0
     endpoints are reviewable before the real drawer (#29) exists. Preview-only, never shipped. */
  function probe(run) {
    const panel = document.createElement('pre')
    panel.setAttribute('data-preview-probe', '')
    panel.style.cssText =
      'position:fixed;right:16px;bottom:16px;max-width:44vw;max-height:46vh;overflow:auto;z-index:99999;' +
      'margin:0;padding:12px 14px;border-radius:10px;background:#0b0e13ee;color:#e6edf3;' +
      'font:11px/1.5 ui-monospace,monospace;border:1px solid #30363d;box-shadow:0 8px 30px #0009'
    panel.textContent = '加载中…'
    document.body.appendChild(panel)
    Promise.resolve()
      .then(run)
      .then(function (value) {
        panel.textContent = JSON.stringify(value, null, 2)
      })
      .catch(function (error) {
        panel.textContent = '请求失败：' + (error && error.message ? error.message : String(error))
      })
  }

  window.addEventListener('load', function () {
    if (open === 'needs-you-context') {
      probe(function () {
        return window.orca.plugin.request('taskflow.getNeedsYouContext', {
          chatId: 'chat-root',
          source: 'orchestrator',
          limit: 10,
        })
      })
      return
    }
    if (open === 'worker-transcript') {
      probe(function () {
        return fetch('/api/worker/dispatch-x/transcript?limit=10').then(function (response) {
          return response.json()
        })
      })
      return
    }
    if (open === 'issues') {
      waitFor(
        function () {
          return document.getElementById('github-issues')
        },
        3000,
        function (button) {
          button.click()
        },
      )
      return
    }
    if (open === 'worker-routes') {
      waitFor(
        function () {
          return document.getElementById('open-settings')
        },
        3000,
        function (button) {
          button.click()
          waitFor(
            function () {
              return document.querySelector('[data-role="tab-worker-routes"]')
            },
            4000,
            function (tab) {
              tab.click()
            },
          )
        },
      )
      return
    }
    if (open === 'cli') {
      waitFor(
        function () {
          return document.getElementById('open-settings')
        },
        3000,
        function (button) {
          button.click()
        },
      )
      waitFor(
        function () {
          return document.querySelector('[data-role="tab-cli"]')
        },
        4000,
        function (tab) {
          tab.click()
          if (scenario === 'cli-confirm') {
            waitFor(
              function () {
                return document.querySelector('[data-role="cli-action"][data-cli-id="opencode"]')
              },
              5000,
              function (action) {
                action.click()
              },
            )
          }
          if (scenario === 'cli-running' || scenario === 'cli-failed' || scenario === 'cli-cancelled') {
            waitFor(
              function () {
                return document.querySelector('[data-role="cli-action"][data-cli-id="opencode"]')
              },
              5000,
              function (action) {
                action.click()
                waitFor(
                  function () {
                    return document.querySelector('[data-role="cli-confirm-run"][data-cli-id="opencode"]')
                  },
                  5000,
                  function (confirm) {
                    confirm.click()
                    if (scenario === 'cli-cancelled') {
                      waitFor(
                        function () {
                          return document.querySelector('[data-role="cli-cancel"]')
                        },
                        5000,
                        function (cancel) {
                          cancel.click()
                        },
                      )
                    }
                  },
                )
              },
            )
          }
        },
      )
      return
    }
    if (open === 'drawer') {
      waitFor(
        function () {
          return document.getElementById('open-settings')
        },
        3000,
        function (button) {
          button.click()
        },
      )
      return
    }
    if (open === 'watchdog') {
      // The pill only exists once the scan found something; the mock always has four findings.
      waitFor(
        function () {
          return document.querySelector('#watchdog-pill:not(.tf-hidden)')
        },
        4000,
        function (pill) {
          pill.click()
        },
      )
      return
    }
    if (open === 'toast') {
      // 5B: clicking a todo's「开始」fires the bottom-centred jump toast, so a screenshot is stable.
      waitFor(
        function () {
          return document.querySelector('[data-lane-body="unassigned"] [data-action="start-todo"]')
        },
        4000,
        function (button) {
          button.click()
        },
      )
      return
    }
    if (open === 'todo') {
      waitFor(
        function () {
          return document.querySelector('.tf-column[data-lane="unassigned"] [data-action="create-todo"]')
        },
        4000,
        function (button) {
          button.click()
        },
      )
      return
    }
    if (open === 'finish') {
      // v0.11.0: click a card's「完成收尾」so a safety-redline refusal surfaces as a plain toast.
      waitFor(
        function () {
          return (
            document.querySelector('[data-action="finish-card"][data-card-id="chat-root"]') ||
            document.querySelector('[data-action="finish-card"]')
          )
        },
        4000,
        function (button) {
          button.click()
        },
      )
    }
  })
})()
