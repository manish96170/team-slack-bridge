// Isolated local-profile channel tools. The surrounding transport supplies the
// selected account context; never select another account or use ambient env.
import { createChannel, listChannelMembers, searchCustomEmoji } from '../core/channel-tools.js'
import { channelSchemas } from './schema.channel-tools.js'
import { validateArguments } from './validation.js'

function validate(schema, args) {
  const detail = validateArguments(schema, args)
  return detail ? { ok: false, error: 'invalid-arguments', detail, retryable: false } : null
}

function readIdentity(args, ctx) {
  const tokenSource = args.tokenSource === 'bot' ? 'bot' : 'user'
  return { tokenSource, token: tokenSource === 'bot' ? ctx.env?.SLACK_BOT_TOKEN : ctx.env?.SLACK_USER_TOKEN }
}

export const channelTools = {
  slack_create_channel: {
    name: 'slack_create_channel',
    description: 'Create a public or private channel as the selected account’s locally authorized human only (user token; channels:write for public, groups:write for private). First verify the selected workspace and acting user identity, show the human the exact name and visibility, and obtain explicit approval for all four before setting confirm:true. Without confirmation, returns a no-write preview; dryRun:true is also tokenless and never writes. No invites, topic, or messages. The workspace cannot be overridden with a team ID. A failure with outcomeUnknown requires inspection before retrying.',
    inputSchema: channelSchemas.slack_create_channel,
    handler: async (args, ctx) => {
      const error = validate(channelSchemas.slack_create_channel, args)
      if (error) return error
      const result = await createChannel({
        token: ctx.env?.SLACK_USER_TOKEN,
        name: args.name,
        isPrivate: args.isPrivate,
        confirm: args.confirm,
        dryRun: args.dryRun,
        slackCall: ctx.slackCall,
      })
      return { ...result, tokenSource: 'user', ...(ctx.accountName ? { accountName: ctx.accountName } : {}) }
    },
  },
  slack_channel_members: {
    name: 'slack_channel_members',
    description: 'List member IDs for an exact channel ID (channels:read or groups:read). Uses the selected account’s user token by default, or its bot token only when tokenSource:"bot" is explicit; never falls back. Follows Slack cursors up to the bounded limit and returns nextCursor and truncated for continuation. dryRun:true previews without a token or Slack call.',
    inputSchema: channelSchemas.slack_channel_members,
    handler: async (args, ctx) => {
      const error = validate(channelSchemas.slack_channel_members, args)
      if (error) return error
      const { token, tokenSource } = readIdentity(args, ctx)
      const result = await listChannelMembers({ token, channel: args.channel, limit: args.limit, cursor: args.cursor, dryRun: args.dryRun, slackCall: ctx.slackCall })
      return { ...result, tokenSource }
    },
  },
  slack_search_emoji: {
    name: 'slack_search_emoji',
    description: 'Search the selected workspace’s custom emoji names (emoji:read), case-insensitively. Returns matching names and URL or alias values; this does not search standard Unicode emoji. Uses the user token by default, or the bot token only with explicit tokenSource:"bot"; never falls back. Results are bounded and report total and truncation. dryRun:true previews without a token or Slack call.',
    inputSchema: channelSchemas.slack_search_emoji,
    handler: async (args, ctx) => {
      const error = validate(channelSchemas.slack_search_emoji, args)
      if (error) return error
      const { token, tokenSource } = readIdentity(args, ctx)
      const result = await searchCustomEmoji({ token, query: args.query, limit: args.limit, dryRun: args.dryRun, slackCall: ctx.slackCall })
      return { ...result, tokenSource }
    },
  },
}
