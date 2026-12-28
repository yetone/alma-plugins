import test from 'node:test'
import assert from 'node:assert/strict'
import manifest from './manifest.json' with { type: 'json' }

test('Alma allows the configuration and status commands to display notifications', () => {
  assert.ok(manifest.permissions.includes('notifications'))
})
