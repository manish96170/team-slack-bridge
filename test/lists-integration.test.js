import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listSchemas } from '../mcp/schema.lists.js'
import { listTools, LISTS_MCP_INSTRUCTIONS } from '../mcp/tools.lists.js'
import { validateArguments } from '../mcp/validation.js'
import { createListItem } from '../core/lists.js'

const handler = listTools.slack_lists.handler
const human = { env: { SLACK_USER_TOKEN: 'fake-human-token', SLACK_BOT_TOKEN: 'fake-bot-token' } }
const botOnly = { env: { SLACK_BOT_TOKEN: 'fake-bot-token' } }
const none = { env: {} }
const cell = { row_id: 'Rec1', column_id: 'Col1', checkbox: false }
const column = { key: 'title', name: 'Title', type: 'text', is_primary_column: true }
const cases = [
  [{ action: 'create', name: 'Sprint', schema: [column], todoMode: false }, 'slackLists.create', { name: 'Sprint', schema: [column], todo_mode: false }],
  [{ action: 'update', listId: 'F1', todoMode: false, descriptionBlocks: [] }, 'slackLists.update', { id: 'F1', description_blocks: [], todo_mode: false }],
  [{ action: 'items_list', listId: 'F1', limit: 5, cursor: 'next', archived: false }, 'slackLists.items.list', { list_id: 'F1', include_list: true, limit: 5, cursor: 'next', archived: false }],
  [{ action: 'item_info', listId: 'F1', itemId: 'Rec1', includeIsSubscribed: false }, 'slackLists.items.info', { list_id: 'F1', id: 'Rec1', include_is_subscribed: false }],
  [{ action: 'item_create', listId: 'F1', initialFields: [{ column_id: 'Col1', checkbox: false }], parentItemId: 'Rec0' }, 'slackLists.items.create', { list_id: 'F1', initial_fields: [{ column_id: 'Col1', checkbox: false }], parent_item_id: 'Rec0' }],
  [{ action: 'items_update', listId: 'F1', cells: [cell] }, 'slackLists.items.update', { list_id: 'F1', cells: [cell] }],
]

function fakeSlack(result = { ok: true }) {
  const calls = []
  const slackCall = async (method, token, body, options) => {
    calls.push({ method, token, body, options })
    return result
  }
  return { calls, slackCall }
}

test('isolated registration objects expose exactly one strict user-only action tool', () => {
  assert.deepEqual(Object.keys(listSchemas), ['slack_lists'])
  assert.deepEqual(Object.keys(listTools), ['slack_lists'])
  assert.equal(listTools.slack_lists.name, 'slack_lists')
  assert.equal(listTools.slack_lists.inputSchema, listSchemas.slack_lists)
  assert.equal(listSchemas.slack_lists.additionalProperties, false)
  assert.deepEqual(listSchemas.slack_lists.properties.action.enum, cases.map(([args]) => args.action))
  for (const forbidden of ['viaBot', 'anonymousMessage', 'token', 'tokenSource']) assert.equal(listSchemas.slack_lists.properties[forbidden], undefined)
  assert.match(listTools.slack_lists.description, /paid plan/)
  assert.match(listTools.slack_lists.description, /exact selected workspace/)
  assert.match(listTools.slack_lists.description, /explicit yes/)
  assert.match(LISTS_MCP_INSTRUCTIONS, /SLACK LIST WRITES REQUIRE APPROVAL EVERY TIME/)
  assert.match(listSchemas.slack_lists.properties.confirm.description, /fresh approval/)
  assert.doesNotMatch(listTools.slack_lists.inputSchema.properties.action.enum.join(','), /delete/)
})

test('schema rejects missing action, unknown identity, wrong types and actions', () => {
  const schema = listSchemas.slack_lists
  assert.equal(validateArguments(schema, {}), 'missing required argument: action')
  assert.match(validateArguments(schema, { action: 'delete' }), /^action must be one of/)
  assert.equal(validateArguments(schema, { action: 'create', name: 'x', viaBot: true }), 'unknown argument: viaBot')
  assert.equal(validateArguments(schema, { action: 'create', name: 'x', confirm: 'true' }), 'confirm must be boolean')
  assert.equal(validateArguments(schema, { action: 'items_update', cells: ['not an object'] }), 'cells[0] must be object')
})

test('all six actions preview without any token or Slack calls', async () => {
  const fake = fakeSlack()
  for (const [args, method, body] of cases) {
    const result = await handler({ ...args, dryRun: true }, none, fake)
    assert.deepEqual(result, { ok: true, dryRun: true, request: { method, body } }, args.action)
  }
  assert.equal(fake.calls.length, 0)
})

test('only selected user token is accepted, including for reads; never use bot fallback', async () => {
  const fake = fakeSlack()
  for (const [args] of cases) {
    assert.deepEqual(await handler({ ...args, confirm: true }, botOnly, fake), { ok: false, error: 'user-token-required', retryable: false })
  }
  assert.equal(fake.calls.length, 0)
  for (const [args, method, body] of cases) {
    assert.deepEqual(await handler({ ...args, confirm: true }, human, fake), { ok: true })
    const call = fake.calls.at(-1)
    assert.equal(call.token, 'fake-human-token')
    assert.equal(call.method, method)
    assert.deepEqual(call.body, body)
    assert.deepEqual(call.options, ['items_list', 'item_info'].includes(args.action) ? undefined : { noRetry: true })
  }
})

test('every write refuses without literal confirm:true and returns exact request to review', async () => {
  const fake = fakeSlack()
  for (const [args, method, body] of cases.filter(([args]) => !['items_list', 'item_info'].includes(args.action))) {
    for (const confirm of [undefined, false]) {
      const result = await handler({ ...args, confirm }, human, fake)
      // Omitted confirmation is represented by omitting the property, not undefined.
      if (confirm === undefined) {
        assert.match(result.error, /^invalid-arguments: confirm must be boolean/)
      } else {
        assert.equal(result.error, 'confirm-required')
        assert.deepEqual(result.request, { method, body })
      }
    }
    assert.equal((await handler(args, human, fake)).error, 'confirm-required')
    assert.match((await handler({ ...args, confirm: 'true' }, human, fake)).error, /confirm must be boolean/)
  }
  assert.equal(fake.calls.length, 0)
})

test('action-specific, nested and core validation reject malformed or silently ignored input', async () => {
  const fake = fakeSlack()
  const run = args => handler({ ...args, dryRun: true }, none, fake)
  assert.equal((await run({ action: 'update', listId: 'F1', name: 'x', schema: [column] })).error, 'argument-not-valid-for-update: schema')
  assert.equal((await run({ action: 'items_list', listId: 'F1', name: 'ignored' })).error, 'argument-not-valid-for-items_list: name')
  assert.equal((await run({ action: 'create', name: 'x', schema: [{ ...column, extra: true }] })).error, 'unknown-schema-column-field: extra')
  assert.equal((await run({ action: 'create', name: 'x', schema: [{ ...column, options: [] }] })).error, 'schema-column-options-must-be-object')
  assert.equal((await run({ action: 'items_update', listId: 'F1', cells: [{ ...cell, arbitrary: [] }] })).error, 'unknown-cells-field: arbitrary')
  assert.equal((await run({ action: 'item_create', listId: 'F1', initialFields: [{ ...cell }] })).error, 'unknown-initialFields-field: row_id')
  assert.equal((await run({ action: 'items_update', listId: 'F1', cells: [{ ...cell, checkbox: 'false' }] })).error, 'cells-checkbox-must-be-boolean')
  assert.equal((await run({ action: 'items_update', listId: 'F1', cells: [{ row_id: 'R', column_id: 'C', user: [1] }] })).error, 'invalid-cells-user-value')
  assert.equal((await run({ action: 'items_update', listId: 'F1', cells: [{ column_id: 'C', checkbox: true }] })).error, 'cell-row-id-required')
  assert.equal((await run({ action: 'items_update', listId: 'F1', cells: [] })).error, 'cells-must-contain-1-to-100-items')
  assert.equal((await run({ action: 'items_list', listId: 'F1', limit: 1.5 })).error, 'limit-must-be-integer-1-to-5000')
  assert.equal(fake.calls.length, 0)
})

test('ambiguous transient write failures require inspection; known rejections remain known', async () => {
  for (const error of ['network-error: connection lost', 'internal_error', 'fatal_error', 'request_timeout', 'service_unavailable']) {
    const fake = fakeSlack({ ok: false, error, retryable: true })
    const result = await createListItem({ token: 'fake', listId: 'F1', confirm: true, slackCall: fake.slackCall })
    assert.deepEqual(result, { ok: false, error, retryable: false, outcomeUnknown: true })
    assert.equal(fake.calls.length, 1)
    assert.deepEqual(fake.calls[0].options, { noRetry: true })
  }
  const unavailable = fakeSlack({ ok: false, error: 'service_unavailable', retryable: false })
  assert.equal((await createListItem({ token: 'fake', listId: 'F1', confirm: true, slackCall: unavailable.slackCall })).outcomeUnknown, true)
  for (const known of [
    { ok: false, error: 'rate-limited', retryable: true, retryAfter: 5 },
    { ok: false, error: 'ratelimited', retryable: true },
    { ok: false, error: 'missing_scope', retryable: false },
    { ok: false, error: 'invalid_arguments', retryable: false },
  ]) {
    const fake = fakeSlack(known)
    assert.deepEqual(await createListItem({ token: 'fake', listId: 'F1', confirm: true, slackCall: fake.slackCall }), known)
    assert.equal(fake.calls.length, 1)
  }
})
