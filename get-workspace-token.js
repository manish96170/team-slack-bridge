#!/usr/bin/env node
// Install a bot into one explicitly selected workspace and isolated home.
// Never use env.js here: its legacy fallback can point at a different account.
import https from 'node:https'
import { constants, openSync, closeSync, fstatSync, readFileSync, lstatSync, realpathSync, writeFileSync, fchmodSync, fsyncSync, renameSync, unlinkSync } from 'node:fs'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { homedir } from 'node:os'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { loadLocalTlsCert } from './core/local-tls.js'

export const REDIRECT_URI = 'https://localhost:8917/callback'
const PACKAGE_ROOT = dirname(fileURLToPath(import.meta.url))
const USAGE = 'Usage: node get-workspace-token.js --home /absolute/isolated/home --expected-team-id TEAM_ID --expected-app-id APP_ID'

export function parseArgs(args) {
  const values = {}
  for (let i = 0; i < args.length; i += 2) {
    const flag = args[i]
    if (!['--home', '--expected-team-id', '--expected-app-id'].includes(flag) || values[flag] || !args[i + 1] || args[i + 1].startsWith('--')) throw new Error(USAGE)
    values[flag] = args[i + 1]
  }
  if (!values['--home'] || !isAbsolute(values['--home']) || !/^T[A-Z0-9]+$/.test(values['--expected-team-id'] || '') || !/^A[A-Z0-9]+$/.test(values['--expected-app-id'] || '')) throw new Error(USAGE)
  return { home: values['--home'], teamId: values['--expected-team-id'], appId: values['--expected-app-id'] }
}

function readSafeEnv(path) {
  // O_NOFOLLOW plus fstat protects the final component; the home itself must
  // be private, so another user cannot replace entries or ancestor paths.
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW)
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.nlink !== 1 || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) throw new Error('The target .env must be a regular, single-link file owned by you.')
    return { contents: readFileSync(fd, 'utf8'), stat }
  } finally { closeSync(fd) }
}

function parseEnv(contents) {
  const env = {}
  for (const line of contents.split(/\r?\n/)) {
    const match = line.match(/^[ \t]*(?:export[ \t]+)?([A-Za-z_][A-Za-z0-9_]*)[ \t]*=(.*)$/)
    if (!match) continue
    const key = match[1]
    if (Object.hasOwn(env, key)) throw new Error('Duplicate .env assignment; resolve it before running this helper.')
    env[key] = match[2].trim()
  }
  return env
}

export function prepareTarget({ home, teamId, appId }) {
  if (!home || !isAbsolute(home) || !/^T[A-Z0-9]+$/.test(teamId || '') || !/^A[A-Z0-9]+$/.test(appId || '')) throw new Error(USAGE)
  const resolved = resolve(home)
  const actual = realpathSync(resolved)
  if (actual !== resolved || actual === realpathSync(PACKAGE_ROOT) || actual === resolve(homedir(), '.team-slack-bridge')) throw new Error('Choose an existing isolated home without symlinks; the package and default home are not allowed.')
  const stat = lstatSync(actual)
  if (!stat.isDirectory() || (stat.mode & 0o022) || (typeof process.getuid === 'function' && stat.uid !== process.getuid())) throw new Error('The isolated home must be owned by you and not writable by others.')
  // A private home is not sufficient if another user can replace it via an
  // untrusted parent. Sticky shared directories such as /tmp are acceptable.
  for (let parent = dirname(actual); ; parent = dirname(parent)) {
    const info = lstatSync(parent)
    const uid = typeof process.getuid === 'function' ? process.getuid() : info.uid
    if (!info.isDirectory() || (info.uid !== 0 && info.uid !== uid) || ((info.mode & 0o022) && !(info.mode & 0o1000))) throw new Error('The isolated home has an unsafe parent directory.')
    if (parent === dirname(parent)) break
  }
  const envPath = join(actual, '.env')
  const snapshot = readSafeEnv(envPath)
  const env = parseEnv(snapshot.contents)
  // A blank placeholder can be filled; any nonempty value needs separate,
  // explicit operator handling outside this tool, even for the same team.
  if (env.SLACK_BOT_TOKEN && !/^(['"])\1$/.test(env.SLACK_BOT_TOKEN)) throw new Error('A bot token already exists. This helper will not replace it; handle it separately with explicit operator consent.')
  if (!env.SLACK_CLIENT_ID || !env.SLACK_CLIENT_SECRET || /[\r\n]/.test(env.SLACK_CLIENT_ID + env.SLACK_CLIENT_SECRET)) throw new Error('Set SLACK_CLIENT_ID and SLACK_CLIENT_SECRET in the isolated home .env.')
  return { home: actual, envPath, teamId, appId, env, snapshot }
}

export function saveBotToken(target, token) {
  if (!/^xoxb-[A-Za-z0-9-]+$/.test(token)) throw new Error('Slack returned an invalid bot token.')
  const current = readSafeEnv(target.envPath)
  if (current.stat.dev !== target.snapshot.stat.dev || current.stat.ino !== target.snapshot.stat.ino || current.contents !== target.snapshot.contents) throw new Error('The target .env changed during authorization; no token was saved.')
  const line = `SLACK_BOT_TOKEN=${token}`
  const pattern = /^[ \t]*(?:export[ \t]+)?SLACK_BOT_TOKEN[ \t]*=[^\r\n]*$/m
  const contents = pattern.test(current.contents)
    ? current.contents.replace(pattern, line)
    : current.contents + (current.contents && !current.contents.endsWith('\n') ? '\n' : '') + line + '\n'
  const temp = join(target.home, `.env.oauth-${randomBytes(16).toString('hex')}`)
  let fd
  try {
    fd = openSync(temp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600)
    fchmodSync(fd, 0o600)
    writeFileSync(fd, contents, 'utf8')
    fsyncSync(fd)
    closeSync(fd)
    fd = undefined
    // Recheck after preparing the replacement. This detects ordinary edits,
    // but is not a lock against a concurrent writer between check and rename.
    const latest = readSafeEnv(target.envPath)
    if (latest.stat.dev !== current.stat.dev || latest.stat.ino !== current.stat.ino || latest.contents !== current.contents) throw new Error('The target .env changed during authorization; no token was saved.')
    renameSync(temp, target.envPath)
  } finally {
    if (fd !== undefined) closeSync(fd)
    try { unlinkSync(temp) } catch (error) { if (error.code !== 'ENOENT') throw error }
  }
}

export function createOAuthFlow({ target, scopes, fetchImpl = fetch, onFinished = () => {} }) {
  const state = randomBytes(32).toString('hex')
  const authorize = new URL('https://slack.com/oauth/v2/authorize')
  authorize.search = new URLSearchParams({ client_id: target.env.SLACK_CLIENT_ID, scope: scopes, redirect_uri: REDIRECT_URI, team: target.teamId, state }).toString()
  let used = false
  const handler = async (req, res) => {
    const reply = (status, body) => res.writeHead(status, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' }).end(body)
    let url
    try { url = new URL(req.url, REDIRECT_URI) } catch { reply(400, 'Invalid request.'); return }
    if (req.method !== 'GET' || url.origin !== new URL(REDIRECT_URI).origin || url.pathname !== '/callback') { reply(404, 'Not found.'); return }
    const states = url.searchParams.getAll('state')
    const received = Buffer.from(states[0] || '')
    const expected = Buffer.from(state)
    if (states.length !== 1 || received.length !== expected.length || !timingSafeEqual(received, expected)) { reply(400, 'Invalid OAuth state.'); return }
    if (used) { reply(409, 'OAuth callback already used.'); return }
    used = true
    try {
      const codes = url.searchParams.getAll('code')
      if (url.searchParams.has('error') || codes.length !== 1 || !codes[0]) { reply(400, 'Slack authorization was denied or incomplete.'); return }
      const response = await fetchImpl('https://slack.com/api/oauth.v2.access', {
        method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: target.env.SLACK_CLIENT_ID, client_secret: target.env.SLACK_CLIENT_SECRET, code: codes[0], redirect_uri: REDIRECT_URI }),
        redirect: 'error',
      })
      if (!response.ok) throw new Error('OAuth exchange failed.')
      const data = await response.json()
      if (!data.ok || data.app_id !== target.appId || data.team?.id !== target.teamId || data.token_type !== 'bot' || !data.access_token) throw new Error('OAuth response did not match the expected app and workspace.')
      saveBotToken(target, data.access_token)
      reply(200, 'Authorization verified and bot token saved. You may close this tab.')
    } catch {
      // Never log exceptions: network errors and Slack responses may include
      // authorization codes, tokens, or credentials.
      reply(400, 'Authorization failed or target changed; no token was saved.')
    } finally { onFinished() }
  }
  return { authorizeUrl: authorize.toString(), handler }
}

export async function startLocalServer(tls, handler, port = 8917) {
  const server = https.createServer({ cert: tls.cert, key: tls.key }, handler)
  await new Promise((resolveListen, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', resolveListen)
  })
  return server
}

export async function main(args = process.argv.slice(2)) {
  const target = prepareTarget(parseArgs(args))
  const { env } = target
  let tls
  if (env.SLACK_LOCAL_TLS_CERT || env.SLACK_LOCAL_TLS_KEY) {
    if (!env.SLACK_LOCAL_TLS_CERT || !env.SLACK_LOCAL_TLS_KEY) throw new Error('Set both SLACK_LOCAL_TLS_CERT and SLACK_LOCAL_TLS_KEY, or neither.')
    tls = { cert: readFileSync(env.SLACK_LOCAL_TLS_CERT), key: readFileSync(env.SLACK_LOCAL_TLS_KEY) }
  } else {
    tls = loadLocalTlsCert(target.home)
    if (!tls.ok) throw new Error('Could not set up a local HTTPS certificate.')
  }
  const manifest = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'config/slack-app-manifest.template.json'), 'utf8'))
  let server
  const flow = createOAuthFlow({ target, scopes: manifest.oauth_config.scopes.bot.join(','), onFinished: () => server.close() })
  server = await startLocalServer(tls, flow.handler)
  server.on('error', () => { console.error('Local HTTPS listener failed.'); process.exitCode = 1 })
  console.log(`Register ${REDIRECT_URI} with the Slack app. In a browser signed into the intended workspace, open:`)
  console.log(flow.authorizeUrl)
  console.log('Waiting on HTTPS 127.0.0.1:8917. Trust your local certificate if prompted; never share the callback URL.')
}

// npm links global executables to their package entry points on Unix.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().catch(error => {
    // Only intentionally authored errors are safe to print; filesystem and
    // TLS errors may contain sensitive paths or input.
    console.error(error.message === USAGE || /^(Choose an existing isolated home|The isolated home must|A bot token already exists|Set SLACK_CLIENT_ID|Set both SLACK_LOCAL_TLS|Could not set up a local HTTPS|Duplicate \.env assignment|The target \.env must)/.test(error.message) ? error.message : 'Unable to start securely. Check the isolated home, .env, TLS configuration, and port 8917.')
    process.exitCode = 1
  })
}
