import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createChannel, listChannelMembers, searchCustomEmoji } from '../core/channel-tools.js'

const never = async () => { throw new Error('Slack must not be called') }

test('creation previews exact public/private request without writing or requiring a token', async () => {
  const preview = await createChannel({ name: 'release-2026', isPrivate: true, teamId: 'T123', slackCall: never })
  assert.equal(preview.error, 'confirm-required-to-create-channel')
  assert.deepEqual(preview.request, { method: 'conversations.create', body: { name: 'release-2026', is_private: true, team_id: 'T123' } })
  for (const confirm of [false, 'true', 1, null]) {
    assert.equal((await createChannel({ name: 'release', confirm, slackCall: never })).error, 'confirm-required-to-create-channel')
  }
  const dry = await createChannel({ name: 'release', confirm: true, dryRun: true, slackCall: never })
  assert.deepEqual(dry, { ok: true, dryRun: true, created: false, request: { method: 'conversations.create', body: { name: 'release', is_private: false } } })
})

test('creation validates name and visibility without altering input', async () => {
  for (const name of ['', 'Hello', '#hello', 'hello world', '-_', 'x'.repeat(81), null, 42]) {
    assert.equal((await createChannel({ name, confirm: true, slackCall: never })).error, 'invalid-channel-name')
  }
  assert.equal((await createChannel({ name: 'hello', isPrivate: 'false', slackCall: never })).error, 'invalid-channel-visibility')
  assert.equal((await createChannel({ name: 'hello', teamId: ' T123', slackCall: never })).error, 'invalid-team-id')
  assert.equal((await createChannel({ name: 'hello', confirm: true, slackCall: never })).error, 'no-token')
})

test('creation makes exactly one no-retry write, no invites or topic changes', async () => {
  const calls = []
  const slackCall = async (...args) => {
    calls.push(args)
    return { ok: true, channel: { id: 'C123', name: 'hello', is_private: true } }
  }
  const result = await createChannel({ token: 'chosen-token', name: 'hello', isPrivate: true, confirm: true, slackCall })
  assert.equal(result.created, true)
  assert.equal(result.channel.id, 'C123')
  assert.deepEqual(calls, [['conversations.create', 'chosen-token', { name: 'hello', is_private: true }, { noRetry: true }]])
})

test('creation passes permanent Slack errors through and flags uncertain outcomes', async () => {
  const fail = error => async () => error
  assert.deepEqual(await createChannel({ token: 'x', name: 'hello', confirm: true, slackCall: fail({ ok: false, error: 'name_taken', retryable: false }) }), { ok: false, error: 'name_taken', retryable: false })
  assert.deepEqual(await createChannel({ token: 'x', name: 'hello', confirm: true, slackCall: fail({ ok: false, error: 'network-error', retryable: true }) }), { ok: false, error: 'network-error', retryable: false, outcomeUnknown: true })
  assert.equal((await createChannel({ token: 'x', name: 'hello', confirm: true, slackCall: fail({ ok: false, error: 'service_unavailable', retryable: false }) })).outcomeUnknown, true)
  assert.equal((await createChannel({ token: 'x', name: 'hello', confirm: true, slackCall: fail({ ok: true }) })).outcomeUnknown, true)
})

test('member lookup walks cursors including empty intermediate pages and returns IDs', async () => {
  const calls = []
  const pages = [
    { ok: true, members: ['U1'], response_metadata: { next_cursor: 'one' } },
    { ok: true, members: [], response_metadata: { next_cursor: 'two' } },
    { ok: true, members: ['U2', 'W3'], response_metadata: { next_cursor: '' } },
  ]
  const slackCall = async (...args) => { calls.push(args); return pages.shift() }
  const result = await listChannelMembers({ token: 'x', channel: 'C123', limit: 5, slackCall })
  assert.deepEqual(result, { ok: true, channel: 'C123', members: ['U1', 'U2', 'W3'], nextCursor: '', truncated: false })
  assert.deepEqual(calls.map(([, , body]) => body), [
    { channel: 'C123', limit: 5 }, { channel: 'C123', limit: 4, cursor: 'one' }, { channel: 'C123', limit: 4, cursor: 'two' },
  ])
})

test('member lookup preserves cursor at limit and supports continuation', async () => {
  const calls = []
  const slackCall = async (...args) => {
    calls.push(args)
    return { ok: true, members: ['U1', 'U2'], response_metadata: { next_cursor: 'next' } }
  }
  const result = await listChannelMembers({ token: 'x', channel: 'G123', limit: 2, cursor: 'start', slackCall })
  assert.deepEqual(result, { ok: true, channel: 'G123', members: ['U1', 'U2'], nextCursor: 'next', truncated: true })
  assert.deepEqual(calls[0], ['conversations.members', 'x', { channel: 'G123', limit: 2, cursor: 'start' }])
})

test('member lookup enforces limits, ID-only selection, dry runs and failure propagation', async () => {
  for (const channel of ['general', '#general', 'D123', '', null]) assert.equal((await listChannelMembers({ channel, slackCall: never })).error, 'channel-id-required')
  for (const limit of [0, -1, 1001, 1.1, '20', NaN]) assert.equal((await listChannelMembers({ channel: 'C123', limit, slackCall: never })).error, 'invalid-limit')
  assert.equal((await listChannelMembers({ channel: 'C123', cursor: ' ', slackCall: never })).error, 'invalid-cursor')
  assert.equal((await listChannelMembers({ channel: 'C123', slackCall: never })).error, 'no-token')
  const dry = await listChannelMembers({ channel: 'C123', limit: 1000, cursor: 'start', dryRun: true, slackCall: never })
  assert.deepEqual(dry.request.body, { channel: 'C123', limit: 200, cursor: 'start' })
  const err = { ok: false, error: 'missing_scope', retryable: false }
  assert.deepEqual(await listChannelMembers({ token: 'x', channel: 'C123', slackCall: async () => err }), err)
  assert.equal((await listChannelMembers({ token: 'x', channel: 'C123', slackCall: async () => ({ ok: true, members: [], response_metadata: { next_cursor: 'repeat' } }) })).error, 'repeated-members-cursor')
  assert.equal((await listChannelMembers({ token: 'x', channel: 'C123', limit: 1, slackCall: async () => ({ ok: true, members: ['U1', 'U2'] }) })).error, 'invalid-members-response')
  assert.equal((await listChannelMembers({ token: 'x', channel: 'C123', slackCall: async () => ({ ok: true, members: [], response_metadata: { next_cursor: 0 } }) })).error, 'invalid-members-cursor')
})

test('member lookup bounds pathological empty pages and returns a continuation', async () => {
  let count = 0
  const slackCall = async () => ({ ok: true, members: [], response_metadata: { next_cursor: `page-${++count}` } })
  const result = await listChannelMembers({ token: 'x', channel: 'C123', slackCall })
  assert.equal(count, 50)
  assert.equal(result.truncated, true)
  assert.equal(result.nextCursor, 'page-50')
})

test('custom emoji search filters names case-insensitively, keeps aliases and caps sorted results', async () => {
  const calls = []
  const slackCall = async (...args) => {
    calls.push(args)
    return { ok: true, emoji: { zebra: 'https://example/z', shipit: 'alias:squirrel', ship: 'https://example/s', shipper: 'alias:ship' } }
  }
  const result = await searchCustomEmoji({ token: 'x', query: ':SHIP:', limit: 2, slackCall })
  assert.deepEqual(result, { ok: true, emoji: [{ name: 'ship', value: 'https://example/s' }, { name: 'shipit', value: 'alias:squirrel' }], total: 3, truncated: true })
  assert.deepEqual(calls, [['emoji.list', 'x', {}]])
})

test('custom emoji validates inputs, supports dry run, and propagates failures', async () => {
  assert.equal((await searchCustomEmoji({ query: 1, slackCall: never })).error, 'invalid-query')
  assert.equal((await searchCustomEmoji({ limit: 201, slackCall: never })).error, 'invalid-limit')
  assert.equal((await searchCustomEmoji({ slackCall: never })).error, 'no-token')
  assert.equal((await searchCustomEmoji({ query: 'a', dryRun: true, slackCall: never })).request.method, 'emoji.list')
  const err = { ok: false, error: 'missing_scope', retryable: false }
  assert.deepEqual(await searchCustomEmoji({ token: 'x', slackCall: async () => err }), err)
  assert.equal((await searchCustomEmoji({ token: 'x', slackCall: async () => ({ ok: true }) })).error, 'invalid-emoji-response')
})
