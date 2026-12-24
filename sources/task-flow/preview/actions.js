/* Preview-only helpers: open the settings / watchdog drawer, the create-todo modal (view D) or walk
   a card from「进行中」into「已完成」so the confirmation modal (view C) can be reviewed at a stable
   URL. Injected by preview/server.mjs. */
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

  window.addEventListener('load', function () {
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
    if (open !== 'modal') return
    waitFor(
      function () {
        return document.querySelector('.tf-column[data-lane="in_progress"] .tf-card')
      },
      4000,
      function (card) {
        const target = document.querySelector('[data-lane-body="done"]')
        if (!target) return
        const fire = function (type, node) {
          node.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true }))
        }
        fire('dragstart', card)
        fire('dragover', target)
        fire('drop', target)
        fire('dragend', card)
      },
    )
  })
})()
