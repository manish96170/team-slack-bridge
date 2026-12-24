import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, statSync, symlinkSync, linkSync, rmSync, realpathSync, chmodSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import https from 'node:https'
import { loadLocalTlsCert } from '../core/local-tls.js'
import { prepareTarget, parseArgs, createOAuthFlow, startLocalServer, REDIRECT_URI } from '../get-workspace-token.js'

const initial = '# preserved\nSLACK_CLIENT_ID=fake-client\nSLACK_CLIENT_SECRET=fake-secret\n\nSLACK_BOT_TOKEN=\nUNRELATED=untouched\n'
const options = home => ({ home, teamId: 'T123', appId: 'A123' })
const slack = overrides => ({ ok: true, json: async () => ({ ok: true, app_id: 'A123', team: { id: 'T123' }, token_type: 'bot', access_token: 'xoxb-fake-token', ...overrides }) })

test('npm-style executable symlink runs the workspace installer', { skip: process.platform === 'win32' }, async () => {
  await withHome(home => {
    const bin = join(home, 'tsb-get-workspace-token')
    symlinkSync(fileURLToPath(new URL('../get-workspace-token.js', import.meta.url)), bin)
    const run = spawnSync(process.execPath, [bin], { encoding: 'utf8' })
    assert.equal(run.status, 1)
    assert.match(run.stderr, /Usage: .*--expected-team-id/)
  })
})

async function withHome(fn, contents = initial) {
  const home = mkdtempSync(join(realpathSync(tmpdir()), 'workspace-oauth-test-'))
  try {
    writeFileSync(join(home, '.env'), contents, { mode: 0o600 })
    await fn(home)
  } finally { rmSync(home, { recursive: true, force: true }) }
}

function call(handler, url, method = 'GET') {
  return new Promise((resolve, reject) => {
    const res = { writeHead(status, headers) { this.status = status; this.headers = headers; return this }, end(body) { resolve({ status: this.status, headers: this.headers, body }) } }
    Promise.resolve(handler({ url, method }, res)).catch(reject)
  })
}

function setup(home, fetchImpl = async () => slack()) {
  const target = prepareTarget(options(home))
  const flow = createOAuthFlow({ target, scopes: 'chat:write', fetchImpl })
  const url = new URL(flow.authorizeUrl)
  return { ...flow, state: url.searchParams.get('state'), authorize: url }
}
const callback = state => `/callback?state=${state}&code=fake-one-time-code`

test('requires explicit absolute isolated home and both expected identities', async () => {
  assert.throws(() => parseArgs([]))
  assert.throws(() => parseArgs(['--home', '/tmp/a', '--expected-team-id', 'T123']))
  assert.throws(() => parseArgs(['--home', 'relative', '--expected-team-id', 'T123', '--expected-app-id', 'A123']))
  assert.throws(() => prepareTarget(options(process.cwd())))
  await withHome(home => {
    const absent = join(home, 'missing')
    mkdirSync(absent)
    assert.throws(() => prepareTarget(options(absent))) // no fallback to package .env
    const symlink = join(home, 'alias')
    symlinkSync(home, symlink)
    assert.throws(() => prepareTarget(options(symlink)))
  })
  const cli = spawnSync(process.execPath, ['get-workspace-token.js'], { cwd: process.cwd(), encoding: 'utf8' })
  assert.equal(cli.status, 1)
  assert.match(cli.stderr, /--expected-team-id/)
})

test('refuses existing tokens, duplicate assignments, symlink and hardlink .env files', async () => {
  for (const value of ['xoxb-existing', '"xoxb-existing"', '#comment']) {
    await withHome(home => assert.throws(() => prepareTarget(options(home)), /already exists/), initial.replace('SLACK_BOT_TOKEN=', `SLACK_BOT_TOKEN=${value}`))
  }
  await withHome(home => assert.throws(() => prepareTarget(options(home)), /Duplicate/), initial + 'SLACK_BOT_TOKEN=xoxb-existing\n')
  await withHome(home => {
    const path = join(home, '.env')
    rmSync(path)
    const real = join(home, 'other')
    writeFileSync(real, initial)
    symlinkSync(real, path)
    assert.throws(() => prepareTarget(options(home)))
    rmSync(path)
    linkSync(real, path)
    assert.throws(() => prepareTarget(options(home)))
  })
  await withHome(home => {
    chmodSync(home, 0o777)
    assert.throws(() => prepareTarget(options(home)), /not writable by others/)
  })
})

test('random state, exact callback path, duplicate state and replay are rejected', async () => {
  await withHome(async home => {
    let calls = 0
    const flow = setup(home, async (endpoint, request) => {
      calls++
      assert.equal(endpoint, 'https://slack.com/api/oauth.v2.access')
      assert.equal(request.body.get('redirect_uri'), REDIRECT_URI)
      assert.equal(request.body.get('code'), 'fake-one-time-code')
      assert.equal(request.redirect, 'error')
      return slack()
    })
    const other = setup(home)
    assert.notEqual(flow.state, other.state)
    assert.match(flow.state, /^[a-f0-9]{64}$/)
    assert.equal(flow.authorize.searchParams.get('redirect_uri'), REDIRECT_URI)
    assert.equal(flow.authorize.searchParams.get('team'), 'T123')
    assert.equal((await call(flow.handler, callback('wrong'))).status, 400)
    assert.equal((await call(flow.handler, `/callback-extra?state=${flow.state}&code=fake`)).status, 404)
    assert.equal((await call(flow.handler, `/callback?state=${flow.state}&state=${flow.state}&code=fake`)).status, 400)
    assert.equal((await call(flow.handler, callback(flow.state), 'POST')).status, 404)
    assert.equal(calls, 0)
    const result = await call(flow.handler, callback(flow.state))
    assert.equal(result.status, 200)
    assert.equal(result.headers['Cache-Control'], 'no-store')
    assert.equal((await call(flow.handler, callback(flow.state))).status, 409)
    assert.equal(calls, 1)
    assert.equal(readFileSync(join(home, '.env'), 'utf8'), initial.replace('SLACK_BOT_TOKEN=', 'SLACK_BOT_TOKEN=xoxb-fake-token'))
    assert.equal(statSync(join(home, '.env')).mode & 0o777, 0o600)
  })
})

test('rejects incorrect Slack app or team and malformed/error responses without writing', async () => {
  for (const response of [slack({ app_id: 'A999' }), slack({ team: { id: 'T999' } }), slack({ team: null }), slack({ ok: false }), slack({ token_type: 'user' }), slack({ access_token: 'xoxb-token\nOTHER=bad' }), { ok: false }]) {
    await withHome(async home => {
      const flow = setup(home, async () => response)
      assert.equal((await call(flow.handler, callback(flow.state))).status, 400)
      assert.equal(readFileSync(join(home, '.env'), 'utf8'), initial)
    })
  }
})

test('Slack error or missing or duplicate code consumes the valid callback without exchange', async () => {
  for (const query of ['error=access_denied', '', 'code=one&code=two', 'error=denied&code=one']) {
    await withHome(async home => {
      let calls = 0
      const flow = setup(home, async () => { calls++; return slack() })
      assert.equal((await call(flow.handler, `/callback?state=${flow.state}&${query}`)).status, 400)
      assert.equal((await call(flow.handler, callback(flow.state))).status, 409)
      assert.equal(calls, 0)
      assert.equal(readFileSync(join(home, '.env'), 'utf8'), initial)
    })
  }
})

test('fails if the target changes during the exchange, including a newly added token', async () => {
  await withHome(async home => {
    const changed = initial.replace('SLACK_BOT_TOKEN=', 'SLACK_BOT_TOKEN=xoxb-existing')
    const flow = setup(home, async () => { writeFileSync(join(home, '.env'), changed); return slack() })
    assert.equal((await call(flow.handler, callback(flow.state))).status, 400)
    assert.equal(readFileSync(join(home, '.env'), 'utf8'), changed)
  })
})

test('concurrent callback is rejected before another exchange starts and errors are sanitized', async () => {
  await withHome(async home => {
    let release
    const wait = new Promise(resolve => { release = resolve })
    let calls = 0
    const flow = setup(home, async () => { calls++; await wait; throw new Error('fake-secret fake-one-time-code') })
    const first = call(flow.handler, callback(flow.state))
    assert.equal((await call(flow.handler, callback(flow.state))).status, 409)
    release()
    const result = await first
    assert.equal(result.status, 400)
    assert.doesNotMatch(result.body, /fake-secret|fake-one-time-code/)
    assert.equal(calls, 1)
    assert.equal(readFileSync(join(home, '.env'), 'utf8'), initial)
  })
})

test('HTTPS listener binds IPv4 loopback and accepts a fake OAuth callback', async () => {
  await withHome(async home => {
    const tls = loadLocalTlsCert(home)
    assert.equal(tls.ok, true)
    const flow = setup(home)
    const server = await startLocalServer(tls, flow.handler, 0)
    try {
      const address = server.address()
      assert.equal(address.address, '127.0.0.1')
      const result = await new Promise((resolve, reject) => {
        const req = https.get({ hostname: '127.0.0.1', port: address.port, path: callback(flow.state), rejectUnauthorized: false }, res => {
          let body = ''
          res.on('data', chunk => { body += chunk })
          res.on('end', () => resolve({ status: res.statusCode, body }))
        })
        req.on('error', reject)
      })
      assert.equal(result.status, 200)
      assert.doesNotMatch(result.body, /fake-one-time-code|xoxb-fake-token/)
    } finally {
      await new Promise(resolve => server.close(resolve))
    }
  })
})
