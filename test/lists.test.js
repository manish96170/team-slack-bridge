import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createList, updateList, listListItems, getListItem, createListItem, updateListItems } from '../core/lists.js'

function fakeSlack(responses = {}) {
  const calls = []
  const slackCall = async (method, token, body, options) => {
    calls.push({ method, token, body, options })
    return responses[method] || { ok: true }
  }
  return { calls, slackCall }
}

const schema = [
  { key: 'title', name: 'Title', type: 'text', is_primary_column: true },
  { key: 'status', name: 'Status', type: 'select', options: { choices: [{ value: 'done', label: 'Done', color: 'green' }] } },
]
const richText = [{ type: 'rich_text', elements: [{ type: 'rich_text_section', elements: [{ type: 'text', text: 'Ship' }] }] }]

test('createList previews exact documented schema and requires explicit confirmation', async () => {
  const { calls, slackCall } = fakeSlack({ 'slackLists.create': { ok: true, list_id: 'F1', list_metadata: { schema } } })
  const args = { name: 'Sprint', descriptionBlocks: richText, schema, todoMode: false, slackCall }
  const body = { name: 'Sprint', description_blocks: richText, schema, todo_mode: false }
  assert.deepEqual(await createList({ ...args, dryRun: true }), { ok: true, dryRun: true, request: { method: 'slackLists.create', body } })
  assert.equal((await createList({ ...args, token: 'user-token', confirm: 'true' })).error, 'confirm-required')
  assert.equal((await createList({ ...args, confirm: true })).error, 'no-token')
  assert.equal(calls.length, 0)
  const result = await createList({ ...args, token: 'user-token', confirm: true })
  assert.equal(result.list_id, 'F1')
  assert.deepEqual(result.list_metadata.schema, schema)
  assert.deepEqual(calls[0], { method: 'slackLists.create', token: 'user-token', body, options: { noRetry: true } })
})

test('createList copies documented options without dropping false', async () => {
  const { calls, slackCall } = fakeSlack()
  await createList({ token: 't', name: 'Copy', copyFromListId: 'F0', includeCopiedListRecords: false, confirm: true, slackCall })
  assert.deepEqual(calls[0].body, { name: 'Copy', copy_from_list_id: 'F0', include_copied_list_records: false })
  assert.equal((await createList({ name: 'x', schema, copyFromListId: 'F1', dryRun: true })).error, 'schema-and-copyFromListId-are-incompatible')
  assert.equal((await createList({ name: 'x', includeCopiedListRecords: false, dryRun: true })).error, 'copyFromListId-required-for-includeCopiedListRecords')
})

test('createList validates names, schema structure, primary column and option types', async () => {
  assert.equal((await createList({ name: ' ', dryRun: true })).error, 'name-required')
  assert.equal((await createList({ name: 'x', schema: [], dryRun: true })).error, 'schema-must-be-nonempty-array')
  assert.equal((await createList({ name: 'x', schema: [{}], dryRun: true })).error, 'schema-columns-require-key-name-and-type')
  assert.equal((await createList({ name: 'x', schema: [{ key: 'x', name: 'X', type: 'number', is_primary_column: true }], dryRun: true })).error, 'schema-requires-one-primary-text-column')
  assert.equal((await createList({ name: 'x', schema: [{ ...schema[0], is_primary_column: 'true' }], dryRun: true })).error, 'invalid-primary-column')
  assert.equal((await createList({ name: 'x', descriptionBlocks: 'text', dryRun: true })).error, 'descriptionBlocks-must-be-array')
  assert.equal((await createList({ name: 'x', todoMode: 'false', dryRun: true })).error, 'todoMode-must-be-boolean')
})

test('updateList uses id, preserves false and empty description, and gates mutations', async () => {
  const { calls, slackCall } = fakeSlack()
  const args = { listId: 'F1', name: 'New', descriptionBlocks: [], todoMode: false, slackCall }
  const body = { id: 'F1', name: 'New', description_blocks: [], todo_mode: false }
  assert.deepEqual((await updateList({ ...args, dryRun: true })).request, { method: 'slackLists.update', body })
  assert.equal((await updateList({ ...args, token: 't' })).error, 'confirm-required')
  assert.equal((await updateList({ ...args, token: 't', confirm: true })).ok, true)
  assert.deepEqual(calls[0], { method: 'slackLists.update', token: 't', body, options: { noRetry: true } })
  assert.equal((await updateList({ listId: 'F1', dryRun: true })).error, 'name-descriptionBlocks-or-todoMode-required')
  assert.equal((await updateList({ listId: 'F1', name: ' ', dryRun: true })).error, 'name-must-be-nonempty')
  assert.equal((await updateList({ listId: 'F1', name: 'New', schema, dryRun: true })).error, 'schema-update-not-supported-by-slack-api')
})

test('listListItems includes metadata and returns paging response unmodified', async () => {
  const response = { ok: true, list: { id: 'F1', list_metadata: { schema } }, items: [], response_metadata: { next_cursor: 'next' } }
  const { calls, slackCall } = fakeSlack({ 'slackLists.items.list': response })
  const result = await listListItems({ token: 't', listId: 'F1', limit: 100, cursor: 'prev', archived: false, slackCall })
  assert.deepEqual(result, response)
  assert.deepEqual(calls[0], { method: 'slackLists.items.list', token: 't', body: { list_id: 'F1', include_list: true, limit: 100, cursor: 'prev', archived: false }, options: undefined })
  const preview = await listListItems({ listId: 'F1', includeList: false, dryRun: true, slackCall })
  assert.deepEqual(preview.request.body, { list_id: 'F1', include_list: false })
  assert.equal((await listListItems({ listId: 'F1', limit: 5001, dryRun: true })).error, 'limit-must-be-integer-1-to-5000')
  assert.equal((await listListItems({ listId: 'F1' })).error, 'no-token')
  assert.equal(calls.length, 1)
})

test('getListItem uses the documented row ID and returns list, record and subtasks', async () => {
  const response = { ok: true, list: { id: 'F1' }, record: { id: 'Rec1' }, subtasks: [] }
  const { calls, slackCall } = fakeSlack({ 'slackLists.items.info': response })
  assert.deepEqual(await getListItem({ token: 't', listId: 'F1', itemId: 'Rec1', includeIsSubscribed: false, slackCall }), response)
  assert.deepEqual(calls[0].body, { list_id: 'F1', id: 'Rec1', include_is_subscribed: false })
  assert.equal((await getListItem({ listId: 'F1', dryRun: true })).error, 'itemId-required')
  assert.equal((await getListItem({ listId: 'F1', itemId: 'Rec1', dryRun: true })).request.method, 'slackLists.items.info')
})

test('createListItem sends initial fields, duplicate and parent identifiers with confirmation', async () => {
  const { calls, slackCall } = fakeSlack({ 'slackLists.items.create': { ok: true, item: { id: 'Rec2' } } })
  const initialFields = [{ column_id: 'Col1', rich_text: richText }, { column_id: 'Col2', checkbox: false }]
  const args = { listId: 'F1', initialFields, duplicatedItemId: 'Rec1', parentItemId: 'Rec0', slackCall }
  const body = { list_id: 'F1', initial_fields: initialFields, duplicated_item_id: 'Rec1', parent_item_id: 'Rec0' }
  assert.deepEqual((await createListItem({ ...args, dryRun: true })).request, { method: 'slackLists.items.create', body })
  assert.equal((await createListItem({ ...args, token: 't' })).error, 'confirm-required')
  assert.equal(calls.length, 0)
  assert.equal((await createListItem({ ...args, token: 't', confirm: true })).item.id, 'Rec2')
  assert.deepEqual(calls[0], { method: 'slackLists.items.create', token: 't', body, options: { noRetry: true } })
  assert.deepEqual((await createListItem({ listId: 'F1', dryRun: true })).request.body, { list_id: 'F1' })
})

test('updateListItems supports typed multi-record cells and enforces Slack 100-cell limit', async () => {
  const { calls, slackCall } = fakeSlack()
  const cells = [{ row_id: 'Rec1', column_id: 'Col1', rich_text: richText }, { row_id: 'Rec2', column_id: 'Col2', select: ['done'] }]
  const args = { listId: 'F1', cells, slackCall }
  assert.deepEqual((await updateListItems({ ...args, dryRun: true })).request, { method: 'slackLists.items.update', body: { list_id: 'F1', cells } })
  assert.equal((await updateListItems({ ...args, token: 't', confirm: 1 })).error, 'confirm-required')
  await updateListItems({ ...args, token: 't', confirm: true })
  assert.deepEqual(calls[0], { method: 'slackLists.items.update', token: 't', body: { list_id: 'F1', cells }, options: { noRetry: true } })
  assert.equal((await updateListItems({ listId: 'F1', cells: [], dryRun: true })).error, 'cells-must-contain-1-to-100-items')
  assert.equal((await updateListItems({ listId: 'F1', cells: Array(101).fill(cells[0]), dryRun: true })).error, 'cells-must-contain-1-to-100-items')
  assert.equal((await updateListItems({ listId: 'F1', cells: Array(100).fill(cells[0]), dryRun: true })).ok, true)
})

test('field validation refuses malformed cells and response-only text without calling Slack', async () => {
  const { calls, slackCall } = fakeSlack()
  const check = async field => (await updateListItems({ token: 't', listId: 'F1', cells: [field], confirm: true, slackCall })).error
  assert.equal(await check(null), 'field-column-id-required')
  assert.equal(await check({ row_id: 'R', checkbox: true }), 'field-column-id-required')
  assert.equal(await check({ column_id: 'C', checkbox: true }), 'cell-row-id-required')
  assert.equal(await check({ row_id: 'R', column_id: 'C', text: 'plain' }), 'use-typed-field-value-not-response-fields')
  assert.equal(await check({ row_id: 'R', column_id: 'C' }), 'field-requires-one-typed-value')
  assert.equal(await check({ row_id: 'R', column_id: 'C', user: ['U1'], date: ['2026-11-19'] }), 'field-requires-one-typed-value')
  assert.equal(await check({ row_id: 'R', column_id: 'C', user: 'U1' }), 'invalid-typed-field-value')
  assert.equal((await createListItem({ listId: 'F1', initialFields: 'invalid', dryRun: true })).error, 'fields-must-be-array')
  assert.equal(calls.length, 0)
})

test('Slack failures pass through unchanged; no identity fallback or automatic write retry', async () => {
  const failure = { ok: false, error: 'missing_scope', retryable: false }
  const { calls, slackCall } = fakeSlack({ 'slackLists.items.update': failure, 'slackLists.items.list': failure })
  const cells = [{ row_id: 'Rec1', column_id: 'Col1', checkbox: true }]
  assert.deepEqual(await updateListItems({ token: 't', listId: 'F1', cells, confirm: true, slackCall }), failure)
  assert.deepEqual(await listListItems({ token: 't', listId: 'F1', slackCall }), failure)
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0].options, { noRetry: true })
})
