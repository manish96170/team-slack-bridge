// Local-only: the selected account's user token is the sole identity. The
// parent registry can spread listTools without creating an import cycle.
import { createList, updateList, listListItems, getListItem, createListItem, updateListItems } from '../core/lists.js'
import { listSchemas } from './schema.lists.js'
import { validateArguments } from './validation.js'

const COMMON = ['action', 'confirm', 'dryRun']
const ACTION_FIELDS = {
  create: ['name', 'descriptionBlocks', 'schema', 'copyFromListId', 'includeCopiedListRecords', 'todoMode'],
  update: ['listId', 'name', 'descriptionBlocks', 'todoMode'],
  items_list: ['listId', 'limit', 'cursor', 'archived', 'includeList'],
  item_info: ['listId', 'itemId', 'includeIsSubscribed'],
  item_create: ['listId', 'initialFields', 'duplicatedItemId', 'parentItemId'],
  items_update: ['listId', 'cells'],
}
const ARRAY_TYPES = {
  rich_text: 'object', user: 'string', date: 'string', select: 'string', number: 'number',
  email: 'string', phone: 'string', attachment: 'string', link: 'object', message: 'string',
  rating: 'number', timestamp: 'number', channel: 'string', reference: 'object',
}
const invalid = error => ({ ok: false, error, retryable: false })
const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)

// mcp/validation.js intentionally only validates top-level object fields. Do
// not rely on its array item object checks to enforce nested field names/types.
function validateNested(args) {
  if (args.schema !== undefined) {
    for (const column of args.schema) {
      if (!isObject(column)) return 'invalid-schema-column'
      for (const key of Object.keys(column)) {
        if (!['key', 'name', 'type', 'is_primary_column', 'options'].includes(key)) return `unknown-schema-column-field: ${key}`
      }
      if (column.options !== undefined && !isObject(column.options)) return 'schema-column-options-must-be-object'
    }
  }
  for (const [name, update] of [['initialFields', false], ['cells', true]]) {
    if (args[name] === undefined) continue
    for (const field of args[name]) {
      if (!isObject(field)) return `invalid-${name}-field`
      for (const [key, value] of Object.entries(field)) {
        if (key === 'column_id' || (update && key === 'row_id')) continue
        if (key === 'checkbox') {
          if (typeof value !== 'boolean') return `${name}-checkbox-must-be-boolean`
          continue
        }
        if (!(key in ARRAY_TYPES)) return `unknown-${name}-field: ${key}`
        if (!Array.isArray(value) || value.some(item => ARRAY_TYPES[key] === 'object' ? !isObject(item) : typeof item !== ARRAY_TYPES[key])) return `invalid-${name}-${key}-value`
      }
    }
  }
  return null
}

// The parent may append this to the server's initialize instructions when it
// wires in the tool. The per-tool description repeats it for clients that do
// not consume initialize instructions.
export const LISTS_MCP_INSTRUCTIONS =
  'SLACK LIST WRITES REQUIRE APPROVAL EVERY TIME. Before create, update, item_create, or items_update, preview with dryRun, show the human the exact selected workspace, existing list ID or new list name, operation, and complete content/schema/cell values, and ask for an explicit yes. Only then pass confirm:true for that exact call. Any changed detail or another write needs fresh approval; a refusal or general instruction is not approval. If outcomeUnknown is returned, inspect the list before considering a retry.'

export const listTools = {
  slack_lists: {
    name: 'slack_lists',
    description:
      'Slack Lists, as the selected account’s locally authorized human only (no bot fallback). Slack Lists require a paid plan. Reads require lists:read; writes require lists:write. create makes a standalone list with optional column schema; update changes name, rich-text description or todo mode, not existing column definitions. items_list returns one page and, by default, list metadata and column schema; item_info reads a row; item_create creates a row; items_update changes 1–100 existing row cells. Fields use typed values keyed by column_id (and row_id for updates): rich_text blocks for text, arrays for most types, a boolean for checkbox. No delete action. ' + LISTS_MCP_INSTRUCTIONS,
    inputSchema: listSchemas.slack_lists,
    handler: async (args, ctx, { slackCall } = {}) => {
      const validationError = validateArguments(listSchemas.slack_lists, args)
      if (validationError) return invalid(`invalid-arguments: ${validationError}`)
      const allowed = new Set([...COMMON, ...ACTION_FIELDS[args.action]])
      for (const key of Object.keys(args)) {
        if (!allowed.has(key)) return invalid(`argument-not-valid-for-${args.action}: ${key}`)
      }
      const nestedError = validateNested(args)
      if (nestedError) return invalid(nestedError)
      const token = ctx?.env?.SLACK_USER_TOKEN
      if (!token && !args.dryRun) return invalid('user-token-required')
      const { action, ...params } = args
      const options = { ...params, token, ...(slackCall && { slackCall }) }
      switch (action) {
        case 'create': return createList(options)
        case 'update': return updateList(options)
        case 'items_list': return listListItems(options)
        case 'item_info': return getListItem(options)
        case 'item_create': return createListItem(options)
        case 'items_update': return updateListItems(options)
      }
    },
  },
}
