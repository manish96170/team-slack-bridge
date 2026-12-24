// Slack Lists: list metadata and schema, and records/cells. Slack documents
// schema on create and in items.list(include_list), but no schema edit method.
// Callers supply the selected account's token; there is no identity fallback.
// https://docs.slack.dev/reference/methods/slackLists.create/
// https://docs.slack.dev/reference/methods/slackLists.items.list/

import { callSlack } from './slack.js'

const invalid = error => ({ ok: false, error, retryable: false })
const nonempty = value => typeof value === 'string' && value.trim().length > 0
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value)

// The caller must approve the exact preview separately. Disable the SDK's
// automatic retries: a timed-out write may already have succeeded.
async function mutate({ method, body, token, confirm, dryRun, slackCall }) {
  if (dryRun) return { ok: true, dryRun: true, request: { method, body } }
  if (confirm !== true) return { ...invalid('confirm-required'), request: { method, body } }
  if (!token) return invalid('no-token')
  const result = await slackCall(method, token, body, { noRetry: true })
  // Rate limiting is a known rejection; network failures and Slack's own
  // transient processing errors can instead occur after a write took effect.
  // Do not invite an automatic retry until the caller has inspected the list.
  if (!result.ok &&
      (result.error?.startsWith('network-error:') || ['internal_error', 'fatal_error', 'request_timeout', 'service_unavailable'].includes(result.error))) {
    return { ...result, retryable: false, outcomeUnknown: true }
  }
  return result
}

function validateSchema(schema) {
  if (!Array.isArray(schema) || !schema.length) return 'schema-must-be-nonempty-array'
  if (schema.some(column => !object(column) || !nonempty(column.key) || !nonempty(column.name) || !nonempty(column.type))) return 'schema-columns-require-key-name-and-type'
  if (schema.some(column => column.is_primary_column !== undefined && typeof column.is_primary_column !== 'boolean')) return 'invalid-primary-column'
  const primary = schema.filter(column => column.is_primary_column === true)
  if (primary.length !== 1 || primary[0].type !== 'text') return 'schema-requires-one-primary-text-column'
  return null
}

// Slack expects typed cell values, not the response-only plain `text` field.
// Leave validation of column-specific types/options to Slack so newly supported
// typed values are not silently excluded. Require a value key and a column ID.
function validateFields(fields, { update = false } = {}) {
  if (!Array.isArray(fields)) return 'fields-must-be-array'
  if (update && (fields.length < 1 || fields.length > 100)) return 'cells-must-contain-1-to-100-items'
  for (const field of fields) {
    if (!object(field) || !nonempty(field.column_id)) return 'field-column-id-required'
    if (update && !nonempty(field.row_id)) return 'cell-row-id-required'
    if ('text' in field || 'value' in field || 'key' in field) return 'use-typed-field-value-not-response-fields'
    const valueKeys = Object.keys(field).filter(key => !['column_id', 'row_id'].includes(key))
    if (valueKeys.length !== 1 || field[valueKeys[0]] === undefined || field[valueKeys[0]] === null) return 'field-requires-one-typed-value'
    const value = field[valueKeys[0]]
    if (!(Array.isArray(value) || (valueKeys[0] === 'checkbox' && typeof value === 'boolean'))) return 'invalid-typed-field-value'
  }
  return null
}

export async function createList({ token, name, descriptionBlocks, schema, copyFromListId, includeCopiedListRecords, todoMode, confirm, dryRun, slackCall = callSlack }) {
  if (!nonempty(name)) return invalid('name-required')
  if (descriptionBlocks !== undefined && !Array.isArray(descriptionBlocks)) return invalid('descriptionBlocks-must-be-array')
  if (schema !== undefined) {
    const error = validateSchema(schema)
    if (error) return invalid(error)
  }
  if (copyFromListId !== undefined && !nonempty(copyFromListId)) return invalid('copyFromListId-must-be-nonempty')
  if (schema !== undefined && copyFromListId !== undefined) return invalid('schema-and-copyFromListId-are-incompatible')
  if (includeCopiedListRecords !== undefined && typeof includeCopiedListRecords !== 'boolean') return invalid('includeCopiedListRecords-must-be-boolean')
  if (includeCopiedListRecords !== undefined && !copyFromListId) return invalid('copyFromListId-required-for-includeCopiedListRecords')
  if (todoMode !== undefined && typeof todoMode !== 'boolean') return invalid('todoMode-must-be-boolean')
  const body = {
    name,
    ...(descriptionBlocks !== undefined && { description_blocks: descriptionBlocks }),
    ...(schema !== undefined && { schema }),
    ...(copyFromListId !== undefined && { copy_from_list_id: copyFromListId }),
    ...(includeCopiedListRecords !== undefined && { include_copied_list_records: includeCopiedListRecords }),
    ...(todoMode !== undefined && { todo_mode: todoMode }),
  }
  return mutate({ method: 'slackLists.create', body, token, confirm, dryRun, slackCall })
}

export async function updateList({ token, listId, name, descriptionBlocks, todoMode, schema, confirm, dryRun, slackCall = callSlack }) {
  if (!nonempty(listId)) return invalid('listId-required')
  if (schema !== undefined) return invalid('schema-update-not-supported-by-slack-api')
  if (name !== undefined && !nonempty(name)) return invalid('name-must-be-nonempty')
  if (descriptionBlocks !== undefined && !Array.isArray(descriptionBlocks)) return invalid('descriptionBlocks-must-be-array')
  if (todoMode !== undefined && typeof todoMode !== 'boolean') return invalid('todoMode-must-be-boolean')
  if (name === undefined && descriptionBlocks === undefined && todoMode === undefined) return invalid('name-descriptionBlocks-or-todoMode-required')
  const body = {
    id: listId,
    ...(name !== undefined && { name }),
    ...(descriptionBlocks !== undefined && { description_blocks: descriptionBlocks }),
    ...(todoMode !== undefined && { todo_mode: todoMode }),
  }
  return mutate({ method: 'slackLists.update', body, token, confirm, dryRun, slackCall })
}

// One page only: return response_metadata.next_cursor for the caller to use.
// includeList defaults to true, making metadata/schema available for empty lists.
export async function listListItems({ token, listId, limit, cursor, archived, includeList = true, dryRun, slackCall = callSlack }) {
  if (!nonempty(listId)) return invalid('listId-required')
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 5000)) return invalid('limit-must-be-integer-1-to-5000')
  if (cursor !== undefined && typeof cursor !== 'string') return invalid('cursor-must-be-string')
  if (archived !== undefined && typeof archived !== 'boolean') return invalid('archived-must-be-boolean')
  if (typeof includeList !== 'boolean') return invalid('includeList-must-be-boolean')
  const body = {
    list_id: listId, include_list: includeList,
    ...(limit !== undefined && { limit }),
    ...(cursor !== undefined && { cursor }),
    ...(archived !== undefined && { archived }),
  }
  if (dryRun) return { ok: true, dryRun: true, request: { method: 'slackLists.items.list', body } }
  if (!token) return invalid('no-token')
  return slackCall('slackLists.items.list', token, body)
}

export async function getListItem({ token, listId, itemId, includeIsSubscribed, dryRun, slackCall = callSlack }) {
  if (!nonempty(listId)) return invalid('listId-required')
  if (!nonempty(itemId)) return invalid('itemId-required')
  if (includeIsSubscribed !== undefined && typeof includeIsSubscribed !== 'boolean') return invalid('includeIsSubscribed-must-be-boolean')
  const body = { list_id: listId, id: itemId, ...(includeIsSubscribed !== undefined && { include_is_subscribed: includeIsSubscribed }) }
  if (dryRun) return { ok: true, dryRun: true, request: { method: 'slackLists.items.info', body } }
  if (!token) return invalid('no-token')
  return slackCall('slackLists.items.info', token, body)
}

export async function createListItem({ token, listId, initialFields, duplicatedItemId, parentItemId, confirm, dryRun, slackCall = callSlack }) {
  if (!nonempty(listId)) return invalid('listId-required')
  if (initialFields !== undefined) {
    const error = validateFields(initialFields)
    if (error) return invalid(error)
  }
  if (duplicatedItemId !== undefined && !nonempty(duplicatedItemId)) return invalid('duplicatedItemId-must-be-nonempty')
  if (parentItemId !== undefined && !nonempty(parentItemId)) return invalid('parentItemId-must-be-nonempty')
  const body = {
    list_id: listId,
    ...(initialFields !== undefined && { initial_fields: initialFields }),
    ...(duplicatedItemId !== undefined && { duplicated_item_id: duplicatedItemId }),
    ...(parentItemId !== undefined && { parent_item_id: parentItemId }),
  }
  return mutate({ method: 'slackLists.items.create', body, token, confirm, dryRun, slackCall })
}

export async function updateListItems({ token, listId, cells, confirm, dryRun, slackCall = callSlack }) {
  if (!nonempty(listId)) return invalid('listId-required')
  const error = validateFields(cells, { update: true })
  if (error) return invalid(error)
  return mutate({ method: 'slackLists.items.update', body: { list_id: listId, cells }, token, confirm, dryRun, slackCall })
}
