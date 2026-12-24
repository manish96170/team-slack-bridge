// Channel creation, membership, and custom emoji. The caller selects the
// workspace and token; this module never reads credentials or falls back to a
// different identity. A channel ID is required for membership to avoid
// selecting an ambiguous channel name.
import { callSlack } from './slack.js'

const MAX_MEMBERS = 1000
const MEMBER_PAGE_SIZE = 200 // Slack recommends at most 200 per page.
const MAX_MEMBER_PAGES = 50 // Bound empty or pathological cursor sequences.
const MAX_EMOJI = 200

function validLimit(value, max) {
  return Number.isInteger(value) && value >= 1 && value <= max
}

// confirm:true is only appropriate after approval of this exact name,
// visibility, workspace, and acting identity. No invitations, topic, or
// initial messages are performed by this operation.
export async function createChannel({ token, name, isPrivate = false, teamId, confirm, dryRun, slackCall = callSlack } = {}) {
  if (typeof name !== 'string' || name.length > 80 || !/^[a-z0-9_-]+$/.test(name) || !/[a-z0-9]/.test(name)) {
    return { ok: false, error: 'invalid-channel-name', retryable: false }
  }
  if (typeof isPrivate !== 'boolean') return { ok: false, error: 'invalid-channel-visibility', retryable: false }
  if (teamId !== undefined && (typeof teamId !== 'string' || !teamId.trim() || teamId !== teamId.trim())) {
    return { ok: false, error: 'invalid-team-id', retryable: false }
  }
  const body = { name, is_private: isPrivate, ...(teamId !== undefined ? { team_id: teamId } : {}) }
  const request = { method: 'conversations.create', body }
  if (dryRun) return { ok: true, dryRun: true, created: false, request }
  if (confirm !== true) return { ok: false, error: 'confirm-required-to-create-channel', retryable: false, request }
  if (!token) return { ok: false, error: 'no-token', retryable: false }

  // Do not automatically retry a potentially successful, visible write.
  const result = await slackCall('conversations.create', token, body, { noRetry: true })
  if (!result.ok) {
    const unknown = result.retryable || ['internal_error', 'fatal_error', 'request_timeout', 'service_unavailable'].includes(result.error)
    return unknown ? { ...result, retryable: false, outcomeUnknown: true } : result
  }
  if (!result.channel?.id) return { ok: false, error: 'channel-create-returned-no-channel', retryable: false, outcomeUnknown: true }
  return { ...result, created: true }
}

// Aggregate up to limit members; return Slack's continuation cursor without
// discarding any page. An empty page can still have a continuation cursor.
export async function listChannelMembers({ token, channel, limit = 200, cursor, dryRun, slackCall = callSlack } = {}) {
  if (typeof channel !== 'string' || !/^[CG][A-Z0-9]+$/.test(channel)) {
    return { ok: false, error: 'channel-id-required', retryable: false }
  }
  if (!validLimit(limit, MAX_MEMBERS)) return { ok: false, error: 'invalid-limit', retryable: false, max: MAX_MEMBERS }
  if (cursor !== undefined && (typeof cursor !== 'string' || !cursor.trim())) return { ok: false, error: 'invalid-cursor', retryable: false }
  const firstBody = { channel, limit: Math.min(limit, MEMBER_PAGE_SIZE), ...(cursor ? { cursor } : {}) }
  if (dryRun) return { ok: true, dryRun: true, request: { method: 'conversations.members', body: firstBody }, limit }
  if (!token) return { ok: false, error: 'no-token', retryable: false }

  const members = []
  const seenCursors = new Set(cursor ? [cursor] : [])
  let nextCursor = cursor
  for (let page = 0; page < MAX_MEMBER_PAGES; page++) {
    const body = { channel, limit: Math.min(limit - members.length, MEMBER_PAGE_SIZE), ...(nextCursor ? { cursor: nextCursor } : {}) }
    const result = await slackCall('conversations.members', token, body)
    if (!result.ok) return result
    if (!Array.isArray(result.members) || result.members.length > body.limit) {
      return { ok: false, error: 'invalid-members-response', retryable: false }
    }
    members.push(...result.members)
    nextCursor = result.response_metadata?.next_cursor ?? ''
    if (typeof nextCursor !== 'string') return { ok: false, error: 'invalid-members-cursor', retryable: false }
    if (!nextCursor) return { ok: true, channel, members, nextCursor: '', truncated: false }
    if (seenCursors.has(nextCursor)) return { ok: false, error: 'repeated-members-cursor', retryable: false }
    seenCursors.add(nextCursor)
    if (members.length >= limit) return { ok: true, channel, members, nextCursor, truncated: true }
  }
  return { ok: true, channel, members, nextCursor, truncated: true }
}

// Slack returns the entire custom emoji map in one non-paginated response.
// Search names locally and retain alias values rather than resolving them to
// an arbitrary or missing target. Results are sorted before applying the cap.
export async function searchCustomEmoji({ token, query = '', limit = 100, dryRun, slackCall = callSlack } = {}) {
  if (typeof query !== 'string') return { ok: false, error: 'invalid-query', retryable: false }
  if (!validLimit(limit, MAX_EMOJI)) return { ok: false, error: 'invalid-limit', retryable: false, max: MAX_EMOJI }
  if (dryRun) return { ok: true, dryRun: true, query, limit, request: { method: 'emoji.list', body: {} } }
  if (!token) return { ok: false, error: 'no-token', retryable: false }
  const result = await slackCall('emoji.list', token, {})
  if (!result.ok) return result
  if (!result.emoji || typeof result.emoji !== 'object' || Array.isArray(result.emoji)) {
    return { ok: false, error: 'invalid-emoji-response', retryable: false }
  }
  const needle = query.trim().replace(/^:/, '').replace(/:$/, '').toLowerCase()
  const matches = Object.entries(result.emoji)
    .filter(([name, value]) => typeof value === 'string' && name.toLowerCase().includes(needle))
    .sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
    .map(([name, value]) => ({ name, value }))
  return { ok: true, emoji: matches.slice(0, limit), total: matches.length, truncated: matches.length > limit }
}
