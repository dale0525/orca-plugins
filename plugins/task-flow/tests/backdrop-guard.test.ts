import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'

// #41 v0.9.2: the create-todo modal and the desktop settings drawer never close on an accidental
// backdrop click; explicit close/cancel, Esc and submit-success behavior stay intact.
const editor = readFileSync(new URL('../src/editor/editor.ts', import.meta.url), 'utf8')
const mobile = readFileSync(new URL('../src/mobile/app.js', import.meta.url), 'utf8')
const drawer = readFileSync(new URL('../src/ui/drawer.ts', import.meta.url), 'utf8')

test('#41 desktop todo modal ignores backdrop clicks but keeps close/cancel/Esc/submit', () => {
  assert.doesNotMatch(editor, /role === 'todo-backdrop'/, 'no click-to-close branch remains for the todo backdrop')
  assert.match(editor, /role === 'todo-close' \|\| role === 'todo-cancel'/, 'explicit close/cancel still close the todo modal')
  assert.match(editor, /if \(event\.key === 'Escape'\)[\s\S]*?closeTodoModal\(\)/, 'Esc still closes the todo modal')
  assert.doesNotMatch(editor, /if \(modalRole === 'modal-backdrop'\)/, 'the multi-tier cleanup modal (and its backdrop branch) is gone')
})

test('#41 mobile todo modal ignores backdrop clicks while confirm/cleanup keep closing', () => {
  assert.match(
    mobile,
    /if \(backdrop\.dataset\.role === 'modal-backdrop'\) \{\s*\/\/[^\n]*\n\s*if \(state\.modal && state\.modal\.type === 'todo'\) return\s*closeModal\(\)/,
    'todo modal backdrop click returns early; other modal types still close',
  )
  assert.match(mobile, /data-action="modal-close"/, 'explicit modal close buttons remain')
  assert.match(mobile, /if \(event\.key !== 'Escape'\) return[\s\S]{0,200}?closeModal\(\)/, 'Esc still closes mobile modals')
})

test('#41 desktop settings drawer ignores backdrop clicks but keeps close/cancel/Esc/save', () => {
  assert.doesNotMatch(drawer, /role === 'drawer-backdrop'/, 'no click-to-close branch remains for the settings backdrop')
  assert.match(drawer, /role === 'drawer-close' \|\| role === 'drawer-cancel'/, 'close/cancel buttons still close the drawer')
  assert.match(drawer, /if \(event\.key === 'Escape'\)[\s\S]*?close\(\)/, 'Esc still closes the drawer')
  assert.match(drawer, /if \(mobileChanged\) \{[\s\S]*?\} else \{\s*close\(\)/, 'save-success auto-close behavior is untouched')
})
