// Standalone local-profile schemas. Workspace selection comes from the
// already-selected account context, never from an agent-supplied team ID.
const DRY_RUN = { type: 'boolean', description: 'Preview the request without calling Slack; no token is required.' }
const TOKEN_SOURCE = {
  type: 'string',
  enum: ['user', 'bot'],
  description: 'Default user: the selected account’s authorized human. Select bot explicitly to use that account’s bot token. No fallback; the result echoes tokenSource.',
}

export const channelSchemas = {
  slack_create_channel: {
    type: 'object',
    properties: {
      name: {
        type: 'string', minLength: 1, maxLength: 80, pattern: '^(?=.*[a-z0-9])[a-z0-9_-]+$',
        description: 'Exact channel name: 1-80 lowercase ASCII letters, numbers, hyphens or underscores; must contain a letter or number.',
      },
      isPrivate: { type: 'boolean', description: 'true creates a private channel; false or omitted creates a public channel. Confirm this exact visibility.' },
      confirm: { type: 'boolean', description: 'Only set true after the human explicitly approves the exact name, selected workspace, visibility, and acting user identity. Otherwise creation is refused with a preview.' },
      dryRun: DRY_RUN,
    },
    required: ['name'],
    additionalProperties: false,
  },
  slack_channel_members: {
    type: 'object',
    properties: {
      channel: { type: 'string', pattern: '^[CG][A-Z0-9]+$', description: 'Exact public or private channel ID (C… or G…), not a name; resolve ambiguity before calling.' },
      limit: { type: 'number', minimum: 1, maximum: 1000, multipleOf: 1, description: 'Maximum member IDs to return (integer 1-1000; default 200). The result gives nextCursor when truncated.' },
      cursor: { type: 'string', minLength: 1, description: 'Continue using nextCursor from a prior result.' },
      tokenSource: TOKEN_SOURCE,
      dryRun: DRY_RUN,
    },
    required: ['channel'],
    additionalProperties: false,
  },
  slack_search_emoji: {
    type: 'object',
    properties: {
      query: { type: 'string', description: 'Case-insensitive substring of a custom emoji name; optional surrounding colons are ignored. Omit to list custom emoji.' },
      limit: { type: 'number', minimum: 1, maximum: 200, multipleOf: 1, description: 'Maximum matching emoji returned (integer 1-200; default 100). The result reports total and truncation.' },
      tokenSource: TOKEN_SOURCE,
      dryRun: DRY_RUN,
    },
    required: [],
    additionalProperties: false,
  },
}
