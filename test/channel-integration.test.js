import { test } from 'node:test'
import assert from 'node:assert/strict'
import { channelSchemas } from '../mcp/schema.channel-tools.js'
import { channelTools } from '../mcp/tools.channel-tools.js'
import { validateArguments } from '../mcp/validation.js'

const names = ['slack_create_channel', 'slack_channel_members', 'slack_search_emoji']
const never = async () => { throw new Error('Slack must not be called') }

function context(env = { SLACK_USER_TOKEN: 'user-token', SLACK_BOT_TOKEN: 'bot-token' }) {
  const calls = []
  const slackCall = async (...args) => {
    calls.push(args)
    if (args[0] === 'conversations.create') return { ok: true, channel: { id: 'C123', name: args[2].name } }
    if (args[0] === 'conversations.members') return { ok: true, members: ['U123'], response_metadata: { next_cursor: '' } }
    if (args[0] === 'emoji.list') return { ok: true, emoji: { ship: 'alias:boat', boat: 'https://example.test/boat' } }
    throw new Error(`unexpected Slack method ${args[0]}`)
  }
  return { calls, ctx: { env, accountName: 'selected', slackCall } }
}

test('isolated registry exports the three tools and strict matching schemas', () => {
  assert.deepEqual(Object.keys(channelSchemas).sort(), names.slice().sort())
  assert.deepEqual(Object.keys(channelTools).sort(), names.slice().sort())
  for (const name of names) {
    assert.equal(channelTools[name].name, name)
    assert.equal(channelTools[name].inputSchema, channelSchemas[name])
    assert.equal(channelSchemas[name].additionalProperties, false)
    assert.equal(typeof channelTools[name].handler, 'function')
    assert.ok(channelTools[name].description.length > 0)
  }
  assert.equal(validateArguments(channelSchemas.slack_create_channel, {}), 'missing required argument: name')
  assert.equal(validateArguments(channelSchemas.slack_channel_members, {}), 'missing required argument: channel')
  assert.equal(validateArguments(channelSchemas.slack_create_channel, { name: 'x', teamId: 'TOTHER' }), 'unknown argument: teamId')
  assert.equal(validateArguments(channelSchemas.slack_create_channel, { name: 'x', tokenSource: 'bot' }), 'unknown argument: tokenSource')
  assert.equal(validateArguments(channelSchemas.slack_search_emoji, { tokenSource: 'other' }), 'tokenSource must be one of: user, bot')
  assert.equal(validateArguments(channelSchemas.slack_channel_members, { channel: 'C123', dryRun: 'true' }), 'dryRun must be boolean')
})

test('creation previews exact name and visibility, is user only, and refuses team override', async () => {
  const { ctx, calls } = context()
  const create = channelTools.slack_create_channel.handler
  const preview = await create({ name: 'project-x', isPrivate: true }, ctx)
  assert.equal(preview.error, 'confirm-required-to-create-channel')
  assert.equal(preview.tokenSource, 'user')
  assert.equal(preview.accountName, 'selected')
  assert.deepEqual(preview.request, { method: 'conversations.create', body: { name: 'project-x', is_private: true } })
  for (const args of [{ name: 'project-x', confirm: 'true' }, { name: 'project-x', confirm: true, teamId: 'TOTHER' }, { name: 'project-x', confirm: true, tokenSource: 'bot' }]) {
    assert.equal((await create(args, ctx)).error, 'invalid-arguments')
  }
  assert.equal(calls.length, 0)
  const created = await create({ name: 'project-x', isPrivate: true, confirm: true }, ctx)
  assert.equal(created.ok, true)
  assert.equal(created.tokenSource, 'user')
  assert.deepEqual(calls, [['conversations.create', 'user-token', { name: 'project-x', is_private: true }, { noRetry: true }]])
})

test('creation cannot fall back to bot and supports tokenless dry run even with confirm', async () => {
  const create = channelTools.slack_create_channel.handler
  const { ctx, calls } = context({ SLACK_BOT_TOKEN: 'bot-token' })
  const noUser = await create({ name: 'test', confirm: true }, ctx)
  assert.equal(noUser.error, 'no-token')
  assert.equal(noUser.tokenSource, 'user')
  const dry = await create({ name: 'test', confirm: true, dryRun: true }, { env: {}, slackCall: never })
  assert.equal(dry.ok, true)
  assert.equal(dry.created, false)
  assert.equal(dry.tokenSource, 'user')
  assert.deepEqual(dry.request.body, { name: 'test', is_private: false })
  assert.equal(calls.length, 0)
})

test('member and emoji reads default to user, explicitly select bot, and echo source', async () => {
  const { ctx, calls } = context()
  const members = channelTools.slack_channel_members.handler
  const emoji = channelTools.slack_search_emoji.handler
  assert.equal((await members({ channel: 'C123' }, ctx)).tokenSource, 'user')
  const botMembers = await members({ channel: 'G123', tokenSource: 'bot', cursor: 'prev', limit: 10 }, ctx)
  assert.equal(botMembers.tokenSource, 'bot')
  assert.deepEqual(botMembers.members, ['U123'])
  assert.equal((await emoji({ query: 'ship' }, ctx)).tokenSource, 'user')
  const botEmoji = await emoji({ tokenSource: 'bot' }, ctx)
  assert.equal(botEmoji.tokenSource, 'bot')
  assert.deepEqual(botEmoji.emoji, [{ name: 'boat', value: 'https://example.test/boat' }, { name: 'ship', value: 'alias:boat' }])
  assert.deepEqual(calls.map(call => call.slice(0, 2)), [
    ['conversations.members', 'user-token'], ['conversations.members', 'bot-token'], ['emoji.list', 'user-token'], ['emoji.list', 'bot-token'],
  ])
  assert.deepEqual(calls[1][2], { channel: 'G123', limit: 10, cursor: 'prev' })
})

test('reads do not silently fall back, invalid selections are rejected and previews need no token', async () => {
  const onlyBot = context({ SLACK_BOT_TOKEN: 'bot-token' })
  const onlyUser = context({ SLACK_USER_TOKEN: 'user-token' })
  for (const [tool, args] of [[channelTools.slack_channel_members, { channel: 'C123' }], [channelTools.slack_search_emoji, {}]]) {
    const missingUser = await tool.handler(args, onlyBot.ctx)
    assert.equal(missingUser.error, 'no-token')
    assert.equal(missingUser.tokenSource, 'user')
    const missingBot = await tool.handler({ ...args, tokenSource: 'bot' }, onlyUser.ctx)
    assert.equal(missingBot.error, 'no-token')
    assert.equal(missingBot.tokenSource, 'bot')
    const invalid = await tool.handler({ ...args, tokenSource: 'someone-else' }, onlyUser.ctx)
    assert.equal(invalid.error, 'invalid-arguments')
    const dry = await tool.handler({ ...args, tokenSource: 'bot', dryRun: true }, { env: {}, slackCall: never })
    assert.equal(dry.ok, true)
    assert.equal(dry.dryRun, true)
    assert.equal(dry.tokenSource, 'bot')
  }
  assert.equal(onlyUser.calls.length, 0)
  assert.equal(onlyBot.calls.length, 0)
})

test('core enforces bounds, names and exact channel IDs for handler calls', async () => {
  const ctx = { env: {}, slackCall: never }
  assert.equal((await channelTools.slack_create_channel.handler({ name: 'Uppercase', dryRun: true }, ctx)).error, 'invalid-channel-name')
  assert.equal((await channelTools.slack_channel_members.handler({ channel: '#general', dryRun: true }, ctx)).error, 'channel-id-required')
  assert.equal((await channelTools.slack_channel_members.handler({ channel: 'C123', limit: 1001, dryRun: true }, ctx)).error, 'invalid-limit')
  assert.equal((await channelTools.slack_search_emoji.handler({ limit: 1.5, dryRun: true }, ctx)).error, 'invalid-limit')
})

test('Slack errors retain the selected identity and do not trigger a fallback', async () => {
  const calls = []
  const ctx = {
    env: { SLACK_USER_TOKEN: 'user-token', SLACK_BOT_TOKEN: 'bot-token' },
    slackCall: async (...args) => { calls.push(args); return { ok: false, error: 'missing_scope', retryable: false } },
  }
  for (const [tool, args] of [[channelTools.slack_channel_members, { channel: 'C123' }], [channelTools.slack_search_emoji, {}]]) {
    const result = await tool.handler({ ...args, tokenSource: 'bot' }, ctx)
    assert.equal(result.error, 'missing_scope')
    assert.equal(result.tokenSource, 'bot')
  }
  assert.deepEqual(calls.map(call => call[1]), ['bot-token', 'bot-token'])
})
