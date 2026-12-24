import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createLocalMcpServer } from '../listen/mcp-http.js'
import { tools as remoteTools } from '../mcp/tools.remote.js'

const cli = fileURLToPath(new URL('../cli/tool.js', import.meta.url))
const names = ['slack_lists', 'slack_create_channel', 'slack_channel_members', 'slack_search_emoji']
const listActions = ['create', 'update', 'items_list', 'item_info', 'item_create', 'items_update']
const daemonPorts = new Set()

// Allow the HTTP client to reach only the test's loopback daemon. If a handler
// accidentally tries to reach Slack, fail before a socket is opened.
function blockExternalConnections() {
  const original = net.Socket.prototype.connect
  const blocked = []
  net.Socket.prototype.connect = function (...args) {
    const target = Array.isArray(args[0]) ? args[0][0] : args[0]
    const host = typeof target === 'object' && target !== null ? target.host : args[1]
    const port = typeof target === 'object' && target !== null ? Number(target.port) : Number(target)
    if (host !== '127.0.0.1' || !daemonPorts.has(port)) {
      blocked.push(`${host}:${port}`)
      throw new Error('external network disabled in capability surface tests')
    }
    return original.apply(this, args)
  }
  return { blocked, restore: () => { net.Socket.prototype.connect = original } }
}

async function withServer(fn) {
  const daemon = createLocalMcpServer({ accountMode: 'single', port: 0 })
  await daemon.listen()
  const port = daemon.server.address().port
  daemonPorts.add(port)
  try {
    return await fn(port)
  } finally {
    await daemon.close()
    daemonPorts.delete(port)
  }
}

async function rpc(port, method, params = {}) {
  const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  })
  assert.equal(response.status, 200)
  const json = await response.json()
  assert.equal(json.error, undefined, JSON.stringify(json.error))
  return json.result
}

async function call(port, name, args) {
  const result = await rpc(port, 'tools/call', { name, arguments: args })
  return { value: JSON.parse(result.content[0].text), isError: result.isError }
}

test('new capability surfaces are local-only, token-safe and reject browser origins', async t => {
  const home = mkdtempSync(join(tmpdir(), 'tsb-capability-surfaces-'))
  const previousHome = process.env.TSB_HOME
  process.env.TSB_HOME = home
  const guard = blockExternalConnections()
  const preload = join(home, 'no-network.cjs')
  const networkMarker = join(home, 'network-attempt')
  // CLI calls have no reason to connect even to loopback. Record attempted
  // connections so a swallowed network error cannot make a test pass.
  writeFileSync(preload, `const net = require('node:net'); const fs = require('node:fs');\nnet.Socket.prototype.connect = function () { fs.writeFileSync(${JSON.stringify(networkMarker)}, 'blocked'); throw new Error('network disabled'); };\n`)
  writeFileSync(join(home, '.env'), '')
  function runCli(args) {
    const result = spawnSync(process.execPath, ['--require', resolve(preload), cli, ...args], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH || '', HOME: home, TSB_HOME: home },
      timeout: 10000,
    })
    assert.equal(result.error, undefined, String(result.error))
    assert.equal(existsSync(networkMarker), false, 'CLI attempted an outbound connection')
    return result
  }
  function cliCall(name, args, dryRun = false) {
    const result = runCli([name, '--args', JSON.stringify(args), ...(dryRun ? ['--dry-run'] : []), '--json'])
    assert.ok(result.stdout, result.stderr)
    return { value: JSON.parse(result.stdout), status: result.status }
  }

  try {
    await t.test('daemon and generic CLI list all four tools, hosted registry lists none', async () => {
      await withServer(async port => {
        const listed = (await rpc(port, 'tools/list')).tools
        const byName = new Map(listed.map(tool => [tool.name, tool]))
        for (const name of names) {
          assert.ok(byName.has(name), `${name} missing from local daemon`)
          assert.equal(Object.hasOwn(remoteTools, name), false, `${name} must not be remotely exposed`)
        }
        assert.deepEqual(byName.get('slack_lists').inputSchema.properties.action.enum, listActions)
      })
      const listed = runCli(['--list'])
      assert.equal(listed.status, 0, listed.stderr)
      const cliNames = new Set(listed.stdout.trim().split(/\r?\n/))
      for (const name of names) assert.ok(cliNames.has(name), `${name} missing from CLI`)
    })

    await t.test('tokenless dry runs work through both local HTTP and CLI', async () => {
      const cases = [
        ['slack_create_channel', { name: 'surface-test', isPrivate: true }, { method: 'conversations.create', body: { name: 'surface-test', is_private: true } }],
        ['slack_lists', { action: 'create', name: 'Surface Test', todoMode: false }, { method: 'slackLists.create', body: { name: 'Surface Test', todo_mode: false } }],
        ['slack_lists', { action: 'items_list', listId: 'F123' }, { method: 'slackLists.items.list', body: { list_id: 'F123', include_list: true } }],
      ]
      await withServer(async port => {
        for (const [name, args, request] of cases) {
          const http = await call(port, name, { ...args, dryRun: true })
          assert.equal(http.isError, false)
          assert.equal(http.value.ok, true)
          assert.equal(http.value.dryRun, true)
          assert.deepEqual(http.value.request, request)
          const cliResult = cliCall(name, args, true)
          assert.equal(cliResult.status, 0)
          assert.equal(cliResult.value.ok, true)
          assert.equal(cliResult.value.dryRun, true)
          assert.deepEqual(cliResult.value.request, request)
        }
      })
    })

    await t.test('unconfirmed channel creation is refused before a write', async () => {
      const args = { name: 'surface-test', isPrivate: true }
      await withServer(async port => {
        const http = await call(port, 'slack_create_channel', args)
        assert.equal(http.isError, true)
        assert.equal(http.value.error, 'confirm-required-to-create-channel')
        assert.deepEqual(http.value.request, { method: 'conversations.create', body: { name: 'surface-test', is_private: true } })
      })
      const result = cliCall('slack_create_channel', args)
      assert.equal(result.status, 1)
      assert.equal(result.value.error, 'confirm-required-to-create-channel')
    })

    await t.test('a bot-only account never substitutes a bot for a user token', async () => {
      writeFileSync(join(home, '.env'), 'SLACK_BOT_TOKEN=fake-bot-token\n')
      const cases = [
        ['slack_create_channel', { name: 'surface-test', confirm: true }, 'no-token'],
        ['slack_channel_members', { channel: 'C123' }, 'no-token'],
        ['slack_search_emoji', {}, 'no-token'],
        ['slack_lists', { action: 'create', name: 'Surface Test', confirm: true }, 'user-token-required'],
        ['slack_lists', { action: 'items_list', listId: 'F123' }, 'user-token-required'],
      ]
      await withServer(async port => {
        for (const [name, args, expected] of cases) {
          const http = await call(port, name, args)
          assert.equal(http.isError, true)
          assert.equal(http.value.error, expected, name)
          if (name !== 'slack_lists') assert.equal(http.value.tokenSource, 'user')
          const result = cliCall(name, args)
          assert.equal(result.status, 1)
          assert.equal(result.value.error, expected, name)
        }
      })
    })

    await t.test('browser-origin JSON tool calls are rejected before execution', async () => {
      await withServer(async port => {
        for (const [name, args] of [
          ['slack_create_channel', { name: 'surface-test', confirm: true }],
          ['slack_lists', { action: 'create', name: 'Surface Test', confirm: true }],
        ]) {
          const response = await fetch(`http://127.0.0.1:${port}/mcp`, {
            method: 'POST',
            headers: { origin: 'https://attacker.example', 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
          })
          assert.equal(response.status, 403)
          assert.equal((await response.json()).error, 'browser-origin-not-allowed')
        }
      })
    })
    assert.deepEqual(guard.blocked, [], 'daemon attempted an outbound connection')
  } finally {
    guard.restore()
    if (previousHome === undefined) delete process.env.TSB_HOME
    else process.env.TSB_HOME = previousHome
    rmSync(home, { recursive: true, force: true })
  }
})
