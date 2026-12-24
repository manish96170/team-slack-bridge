// Local-only Slack Lists schema. Per-action requirements and nested validation
// are also enforced by the handler/core: the bridge validator is shallow.
const text = { type: 'string', minLength: 1 }
const stringArray = { type: 'array', items: { type: 'string' } }
const numberArray = { type: 'array', items: { type: 'number' } }
const objectArray = { type: 'array', items: { type: 'object' } }

const typedValues = {
  rich_text: objectArray,
  user: stringArray,
  date: stringArray,
  select: stringArray,
  checkbox: { type: 'boolean' },
  number: numberArray,
  email: stringArray,
  phone: stringArray,
  attachment: stringArray,
  link: objectArray,
  message: stringArray,
  rating: numberArray,
  timestamp: numberArray,
  channel: stringArray,
  reference: objectArray,
}

const initialField = {
  type: 'object',
  properties: { column_id: text, ...typedValues },
  required: ['column_id'],
  additionalProperties: false,
  description: 'A column_id and exactly one typed value. Text must use rich_text blocks, not a text/value response field.',
}
const cell = {
  ...initialField,
  properties: { row_id: text, ...initialField.properties },
  required: ['row_id', 'column_id'],
  description: 'Existing row_id and column_id plus exactly one typed value. For new rows use item_create.',
}

export const listSchemas = {
  slack_lists: {
    type: 'object',
    description: 'Slack Lists require a paid workspace. Actions use the locally authorized user only. Read schema with items_list; schema definitions can only be provided at create time.',
    properties: {
      action: { type: 'string', enum: ['create', 'update', 'items_list', 'item_info', 'item_create', 'items_update'], description: 'create: create a list; update: change list name/description/todo mode; items_list: read a page and optionally list metadata/schema; item_info: read a record; item_create: add a row; items_update: update cells in existing rows.' },
      listId: { ...text, description: 'Required for every action except create. Slack list file ID (F…). Verify the selected workspace and exact list before acting.' },
      name: { ...text, description: 'create: required list name; update: new name.' },
      descriptionBlocks: { ...objectArray, description: 'create/update: Slack rich_text description blocks, not Markdown.' },
      schema: {
        type: 'array', minItems: 1, description: 'create only: column definitions, exactly one primary text column. Schema changes to an existing list are not supported.',
        items: { type: 'object', properties: { key: text, name: text, type: text, is_primary_column: { type: 'boolean' }, options: { type: 'object', description: 'Slack column-specific options, e.g. select choices, format, or precision.' } }, required: ['key', 'name', 'type'], additionalProperties: false },
      },
      copyFromListId: { ...text, description: 'create: copy an existing list instead of supplying schema.' },
      includeCopiedListRecords: { type: 'boolean', description: 'create: include records from copyFromListId; may expose existing content in the new list.' },
      todoMode: { type: 'boolean', description: 'create/update: enable or disable todo mode, which can create or hide task-tracking columns.' },
      limit: { type: 'number', minimum: 1, maximum: 5000, description: 'items_list: integer 1–5000; returns one page.' },
      cursor: { type: 'string', description: 'items_list: next_cursor from the previous response.' },
      archived: { type: 'boolean', description: 'items_list: return archived rather than normal items.' },
      includeList: { type: 'boolean', description: 'items_list: include parent list metadata and column schema; defaults to true.' },
      itemId: { ...text, description: 'item_info: row/record ID (Rec…). The response also includes list metadata.' },
      includeIsSubscribed: { type: 'boolean', description: 'item_info: include the subscription flag.' },
      initialFields: { type: 'array', items: initialField, description: 'item_create: initial typed values addressed by column_id. For text use rich_text blocks; select/user/date and most other values are arrays, checkbox is boolean.' },
      duplicatedItemId: { ...text, description: 'item_create: record ID to duplicate.' },
      parentItemId: { ...text, description: 'item_create: parent record ID to create a subtask.' },
      cells: { type: 'array', minItems: 1, maxItems: 100, items: cell, description: 'items_update: 1–100 typed cell updates. Each needs row_id, column_id and one typed value. This updates values, not column definitions.' },
      confirm: { type: 'boolean', description: 'All writes require literal true. NEVER set true until the human explicitly approves the exact selected workspace, list (or new list name), operation and complete content/schema/values for this specific call. Preview with dryRun, show it, and ask for explicit yes. Changed details or another write require fresh approval; an unconfirmed refusal is not permission to retry.' },
      dryRun: { type: 'boolean', description: 'Validate and preview the exact Slack method and body without a token or Slack call. Preview is not approval.' },
    },
    required: ['action'],
    additionalProperties: false,
  },
}
