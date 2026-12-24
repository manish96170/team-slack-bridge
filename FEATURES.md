# team-slack-bridge feature guide

This repo has one rule for optional surfaces: default off unless the feature is needed
and the Slack app/config pieces are deliberately enabled.

## Lists, channels and custom emoji (0.1.36)

Use these tools through local stdio MCP, the loopback MCP daemon or `cli/tool.js`.
They are unavailable on the hosted profile. Reauthorize each affected identity
after changing scopes. Existing tokens retain their previous grants.

| Tool | Actions | OAuth scopes |
| --- | --- | --- |
| `slack_lists` | `create`, `update`, `items_list`, `item_info`, `item_create`, `items_update` | User `lists:read` for reads and `lists:write` for writes; paid Slack plan required |
| `slack_create_channel` | Create a public or private channel without invitations | User `channels:write` (public) or `groups:write` (private) |
| `slack_channel_members` | Page through member IDs by channel ID | `channels:read` or `groups:read` |
| `slack_search_emoji` | Search custom emoji names by substring | `emoji:read` |

Member and emoji reads default to the user. Set `tokenSource: "bot"` explicitly
to use the bot's permissions. For list items, follow `response_metadata.next_cursor`;
for channel members, follow `nextCursor`. Stop when the cursor is empty.

Preview each write with `dryRun: true`. Show the workspace, identity and exact
changes, then obtain approval before using `confirm: true`. Inspect the affected
list or channel before retrying an `outcomeUnknown` result. List columns can be
defined at creation. `items_update` changes up to 100 cells per request.

## Required baseline

Runtime:

```bash
nvm use
npm install
npm test
```

Minimum runtime is Node `>=26`; `.nvmrc` pins `26`.

Required files:

- `.env` — local credentials, never committed. Reference shape: `.env.example`.
- `slack-config.json` — local/team routing config, never committed. Reference shape
  (every optional key, with safe placeholder values): `config/slack-config.example.json`.
  Normally written for you by `cli/setup.js init` below — reach for the example file
  directly only when hand-editing a key the wizard doesn't prompt for yet.

Bootstrap:

```bash
node cli/setup.js init
node cli/doctor.js --json
```

## Environment variables

| Variable | Required for | Default |
|---|---|---|
| `SLACK_BOT_TOKEN` | bot posts, DMs, reads, listener, HTTP MCP | required for real Slack calls |
| `SLACK_APP_TOKEN` | Socket Mode listener | optional |
| `SLACK_SIGNING_SECRET` | signed HTTP Events API, slash commands, Slackbot MCP | optional until those surfaces are enabled |
| `SLACK_USER_TOKEN` | local `--as-user` post/DM/edit/upload, local search, `slack_list_channels` | optional |
| `SLACK_CLIENT_ID` / `SLACK_CLIENT_SECRET` | one-time user token OAuth helper | optional |

## Slack app setup

Start from:

```text
config/slack-app-manifest.template.json
```

Baseline bot scopes:

```text
app_mentions:read
channels:history
channels:read
chat:write
commands
files:write
groups:history
groups:read
im:history
im:read
im:write
mpim:history
reactions:write
users:read
users:read.email
```

Socket Mode also needs an app-level token with:

```text
connections:write
```

User token scopes (only if using any `--as-user`/`asUser` capability, local search, or
`slack_list_channels` — none of these are bot scopes, Slack requires them separately):

```text
chat:write
search:read
im:write
channels:read
channels:history
groups:read
groups:history
im:read
im:history
mpim:read
mpim:history
mpim:write
mpim:write.topic
files:write
reactions:write
```

`get-user-token.js`/`npm run get-user-token` requests all of the above. Changing this list
requires reinstalling the app and re-running `npm run get-user-token` — an already-minted
`SLACK_USER_TOKEN` keeps whatever scopes it was minted with.

Slackbot MCP is separate. Only add this when exposing a public HTTPS `/mcp`
endpoint:

```text
mcp:connect
```

Also merge:

```text
config/slackbot-mcp.manifest.fragment.json
```

After changing scopes or manifest settings, reinstall the Slack app.

## Feature switches

### Bot posting

Default: on when `SLACK_BOT_TOKEN` exists, **for the CLI only**. The MCP tools
`slack_post`/`slack_reply`/`slack_dm` default to **off** since D47 (2026-10-25) — see
"Post as user (default, as of D47)" below; pass `viaBot:true` to those three tools to
opt back into this bot-sent behavior.

Use:

```bash
node cli/post.js --channel "#deploys" --text "build finished" --json
node cli/reply.js --channel "#deploys" --thread-ts "123.456" --text "done" --json
node cli/react.js --channel "#deploys" --ts "123.456" --emoji eyes --json
node cli/react.js --channel "#deploys" --ts "123.456" --emoji eyes --remove --json
```

Turn off: remove/withhold `SLACK_BOT_TOKEN`, or avoid using the commands/pass `viaBot`
only when meant.

### Post as user (default, as of D47)

Default (MCP `slack_post`/`slack_reply`/`slack_dm`): **on** — these three tools now
send with `SLACK_USER_TOKEN` unless called with `viaBot:true`, reversed from the
original bot-only behavior (PLAN §18/D47). The reason: a bot-token send is not a
message belonging to its human sender — they can't see it in their own history or
natively Edit/Delete it in Slack, and on a Bot Token shared across a team it carries no
indication of who sent it. Sending as the user fixes both by construction (it really is
their message). The CLI (`cli/post.js` etc., below) is unaffected by this and keeps the
original bot-default — enable with `--as-user` there as before. This asymmetry between
CLI and MCP defaults is deliberate, not an oversight: see PLAN §18.

**`viaBot`/`anonymousMessage` are opt-in only for a human-requested bot-branded/anonymous
message — never set by a calling agent on its own initiative (PLAN D67).** Found live: a
calling agent set both unprompted on a plain status DM. The default itself was already
correct (D47); D67 strengthens every description a model reads before deciding tool-call
arguments — `slack_post`/`slack_reply`/`slack_dm`'s own descriptions, their `viaBot`/
`anonymousMessage` schema fields, and (the strongest lever) a new `instructions` field on
the local MCP `initialize` response (both `mcp/server.js` and `listen/mcp-http.js`),
read once per connection before any tool call. All of this is advisory — nothing here
can force a non-compliant client/model to read or obey it.

Enable (user-token path, either surface):

```bash
npm run get-user-token
```

Use:

```bash
node cli/post.js --channel "#deploys" --text "from me" --as-user --json
node cli/react.js --channel "#deploys" --ts "123.456" --emoji eyes --as-user --json
node cli/react.js --channel "#deploys" --ts "123.456" --emoji eyes --as-user --remove --json
```

Turn off: remove `SLACK_USER_TOKEN` from `.env` (MCP `slack_post`/`slack_reply`/
`slack_dm` then fail clearly with `user-token-required-pass-viaBot-true-to-send-as-the-bot-instead`
rather than silently falling back to the bot).

Remote Slackbot MCP never exposes this (it has no user-token path at all, by design —
§11).

When sending `viaBot:true` anyway: refused outright
(`not-authorized-to-send-as-bot-pass-anonymousMessage-true-to-send-anonymously`) unless
this install can identify its sender (`owner.slackUserId` configured) OR
`anonymousMessage` resolves to `true` (D48 — closes the gap where an unconfigured
install could bot-spam anonymously by accident, not just by declared intent).
`anonymousMessage` is per-call (`true`/`false` always overrides) but also has a
per-install default — `"botSend": { "anonymousMessageDefault": true }` in
`slack-config.json` means `viaBot:true` sends are anonymous unless a caller explicitly
passes `anonymousMessage:false` for that one call (D49). When it
does send: the text gets a visible attribution footer —
`Name (@handle, U...) *no-reply*` (D65) — resolved from `slack-config.json`'s
`owner` (or `_sender withheld_` instead, if resolved anonymous), and the send is
journaled to a local `local_audit` SQLite table (`core/local-audit.js`/`core/sender.js`).
This is the local, trust-the-config-file equivalent of what the remote profile already
does with a signed identity (§11.3); see PLAN §18/§20 for the full reasoning and its
limits.

**If the sender is identified, they also get a private tracking copy — even in
anonymous mode** (`anonymousMessage:true` only hides identity from the recipient, never
from the sender's own record; D48, PLAN §19). The bot DMs them `"You have sent a DM to
<@user> via Bot"` / `"...a bot message in #channel via Bot"` as a thread parent, with
the actual sent text as a single threaded reply underneath — one line per send in their
own DM history, full content one click away. A `viaBot:true` `slack_update_message`/
`slack_delete_message` on the original propagates there too: edit touches only the
threaded reply, delete removes the whole tracking DM. Turn this specific piece off
(keep the attribution/audit, drop the DM) with `"botSendTracking": { "enabled": false }`
in `slack-config.json` — default is `true`. None of it runs on the as-user path above,
so that path's latency is unaffected either way.

### DM as user / edit as user

Default: DM/edit/delete/react **as user** is now the default for `slack_dm`,
`slack_update_message`, `slack_delete_message`, `slack_react`, and `slack_unreact` too
(D47 for `slack_dm`; D60 for the other four — same `viaBot` flag as "Post as user"
above). Requires `SLACK_USER_TOKEN`, and DM specifically is currently blocked live
by a missing scope — see "Known gaps" below.

Use:

```bash
node cli/dm.js --user U0123ABC --text "from me" --as-user --json
node cli/update.js --channel C0123ABC --ts "169…" --text "updated" --as-user --json
```

MCP: `slack_dm_as_user`, `slack_update_message_as_user`, `slack_delete_message_as_user`,
`slack_react_as_user`, `slack_unreact_as_user` — explicit aliases for the now-default
behavior of their bare counterparts, kept for callers who prefer to say it outright
rather than rely on the default. (Earlier revisions of this doc said editing/deleting a
message was "fixed by whichever token originally posted it, not a runtime choice" —
that was true before D60 gave `slack_update_message`/`slack_delete_message` the same
`viaBot` boolean `slack_dm` already had; it is a runtime choice now, same as every other
tool in this table. Slack itself still only lets a token edit/delete a message that
same token posted, so `viaBot` has to match whichever identity actually sent the
original message.) `core/dm.js` caches the opened DM channel per **caller identity**
(`bot:<userId>`/`user:<userId>`) so a bot-opened DM is never reused for an as-user send.

Turn off: remove `SLACK_USER_TOKEN`. Remote Slackbot MCP never exposes this.

**Known gap:** live `conversations.open` with a user token currently fails `missing_scope` until the
Slack app's user scopes include `im:write` and the app is reinstalled/re-authorized — the manifest
template and `get-user-token.js` request it, but that is a manual, one-time owner step not yet done
(see `USER_TOKEN_DM_SUPPORT_PLAN.md`).

### DMs

Default: available locally when bot token exists.

Use:

```bash
node cli/dm.js --user U0123ABC --text "can you check this?" --json
```

`core/dm.js` caches opened DM channel IDs in `.ledger.sqlite`.

Turn off: avoid local DM commands or remove bot DM scopes. Remote Slackbot MCP never
exposes DMs or ask/approval.

### Existing group-DM messaging (MPIM, PLAN D70)

Default: local-only and **always as the locally authorized human** (`SLACK_USER_TOKEN`).
An MPIM belongs to the participating users, not the shared bot; this feature has no
`viaBot`/`anonymousMessage` option and never falls back to the bot.

Use:

```bash
node cli/group-dm-by-name.js --to "Jeremy Smith,John,Alex" --text "hi" --confirm [--company work] [--dry-run] [--json]
tsb-group-dm --to "Jeremy Smith,John,Alex" --text "hi" --confirm [--company work] [--dry-run] [--json]  # global install
```

The names mean **other recipients**; the locally authorized sender is added
automatically. At least two other people are required, so this remains an MPIM rather
than accidentally becoming a one-person DM. It resolves every name inside the selected
company/workspace, finds an exact existing membership set (`you + sorted recipient IDs`),
and posts to that existing `G...` conversation as you.

**Ask-first policy:** if no exact existing MPIM is found, it returns
`mpim-not-found-confirm-create-first` with the resolved people. It never calls
`conversations.open`, never creates a group, and never asks Slack to add members. The
skill/agent asks the human whether creation is wanted. Messaging itself stays
creation-free; creating a group is a separate, explicit tool (next section).

For speed, successful live person lookups and visible MPIM membership edges are persisted
in the selected account's `.ledger.sqlite` (`directory_people`, `mpim_conversations`).
The MPIM index is scoped by Slack workspace plus a fingerprint of the user token identity,
so one person's visible group DMs never leak into another user's index or another company
account. Cache miss/stale state refreshes only MPIMs visible to that user
token via Slack. Remote Slackbot MCP never exposes this: it has no personal user token by
design (D20). Local MCP is supported as `slack_message_group_by_name`; the local daemon
adds its standard optional `account` field in multi-account mode.

### Approval required for all group communication

Group DMs reach several people at once and cannot be quietly undone, so every group
action is gated, in code and in the guidance MCP clients receive:

- **Code:** `slack_message_group_by_name`, `slack_create_group_dm` and
  `slack_set_group_topic` (and their CLIs, `--confirm`) refuse a real action unless
  `confirm: true` is passed. The refusal (`confirm-required-to-message-group-dm`,
  `confirm-required-to-create-group-dm`, `confirm-required-to-set-group-topic`) returns the
  recipients and the exact text/topic so the agent can show them to the human. `dryRun`
  never needs `confirm` and never sends.
- **MCP instructions** (sent on `initialize` by both the stdio server and the local HTTP
  daemon): agents must show the exact recipients and text, get an explicit yes, and only
  then pass `confirm: true`. Approval covers only what the human saw -- changed
  recipients/text, another message, or a different group needs a fresh approval, and a
  general "keep them posted" is not approval. A `confirm-required-*` refusal is a prompt
  to ask, never something to retry with `confirm: true` unprompted.
- This is a guard against an agent acting on its own, not against a human running the
  CLI with `--confirm`.
- **Known gap:** the gate covers the three group tools only. `slack_post`, `slack_reply`
  and `slack_post_as_user` can still be handed a `G…` conversation ID that happens to be
  a group DM (private channels share that prefix, so it cannot be told from the ID alone),
  and are covered by the MCP instructions only, not by code. Enforcing it would need a
  `conversations.info` call on every `G…` post.

### Starting a group DM and setting its topic (MPIM)

Local-only (CLI, stdio MCP and the local HTTP MCP daemon) and **always as the locally
authorized human** (`SLACK_USER_TOKEN`); no bot path, and the remote Slackbot MCP never
exposes either tool. Requires the user token's `mpim:write` (create) and
`mpim:write.topic` (topic) scopes. Every real action needs approval -- see above.

```bash
node cli/group-dm-create.js --to "Jeremy,John,Alex" [--topic "Release sync"] [--text "first message"] --confirm [--company work] [--dry-run] [--json]
tsb-group-dm-create --to "Jeremy,John,Alex" --confirm ...      # global install
node cli/group-topic.js --channel G0123ABCD --topic "Release sync" --confirm [--company work] [--dry-run] [--json]
tsb-group-topic --channel G0123ABCD --topic "..." --confirm        # global install
```

MCP tools: `slack_create_group_dm` (`peopleNames`, optional `topic`, `text`, `confirm`,
`dryRun`) and `slack_set_group_topic` (`channel`, `topic`, `confirm`, `dryRun`).

- Names are the **other** members (two to eight); you are added automatically.
- Creating a group is visible to every member, so a real creation needs `confirm: true`
  / `--confirm`, and should only follow the human explicitly asking for it (typically
  after `mpim-not-found-confirm-create-first`). Without it the tool refuses with
  `confirm-required-to-create-group-dm` and lists who would be included; `dryRun`
  previews the `conversations.open` call.
- An exact existing group is never modified: the result is `created:false` with its
  `conversationId`, and `topic`/`text` are not applied to it.
- `topic` (max 250 chars) and `text` are applied only to a newly created group. A topic
  or message failure after a successful creation is reported (`topicApplied:false` /
  `textSent:false` plus an error) without hiding that the group now exists.
- `slack_set_group_topic` first checks `conversations.info` and refuses anything that is
  not a group DM (`not-a-group-dm`), so it cannot change channel topics.
- A newly created group is added to the same persistent MPIM index, so
  `slack_message_group_by_name` finds it immediately.

### Plain-English cross-company messaging (PLAN D64)

Default: available locally when bot token exists, same posture as "DMs" above — this is
a combined resolve-and-send wrapper around it, not a separate send path.

Use:

```bash
node cli/dm-by-name.js --to "daniel.reed" --company work --text "hi" [--as-user] [--dry-run] [--json]
tsb-dm --to "daniel.reed" --company work --text "hi" [--as-user] [--dry-run] [--json]   # global install
```

`core/people.js`'s `dmByName({ accountName, personName, text, asUser, dryRun })` resolves
`--company` through `core/accounts.js`'s name→home registry (D21) — the local-profile
multi-account registry, deliberately kept separate from `core/tenant-store.js`'s
team_id-keyed one (D54), which resolves an incoming *signed webhook*, not a *human-typed
name*. An install where a company is only registered in `tenants.json` so far needs it
registered in `accounts.json` under a friendly name too (`node cli/accounts.js add
work --home <that tenant's home>`) before `--company work` means anything.

`--company` omitted uses the registry's own registered default
(`node cli/accounts.js set-default work`). Resolves the person via
`core/directory.js`'s live `lookupUser` (live-first — a config-file-first attempt would
only save one Slack round trip for someone already in that account's
`slack-config.json`, and this feature's whole point is reaching people who are not) and
sends with `core/dm.js`'s `dm()`, using that same resolved account's own token — one
combined result (`{ ok, account, person, send }`) describing one action, not two
disjoint calls. `ambiguous-user` and every other `lookupUser` refusal propagate through
unchanged.

**The specific refusal this feature exists for**: no `--company` given AND no usable
registered default either (only reachable if the registry itself resolves to nothing —
e.g. a hand-crafted `accounts.json` with zero accounts, since `addAccount`/
`setDefaultAccount` always keep a `default` key pointing at *something* once any account
is registered) → `error:"no-company-specified-and-no-default-configured"`, distinct from
an explicitly-named-but-unregistered `--company` (`account-not-found`). The CLI itself
stays non-interactive; `skill/SKILL.md` is where an agent is instructed to ask the human
which company on that specific refusal, never guess.

`--dry-run` skips the send only — the directory lookup is a real Slack read either way,
so a `--dry-run` call still needs a working bot token.

Turn off: remove the bot token, or avoid the command. **CLI-only — no MCP tool exists for
this (deliberately, D64's scope).** Not reachable from the stdio MCP server
(`mcp/server.js`), the local MCP daemon (`listen/mcp-http.js`, which shares
`mcp/tools.local.js` with the stdio server), or the remote profile
(`mcp/tools.remote.js`). An agent using the MCP surfaces instead reaches for
`slack_lookup_user` + `slack_dm` as two separate calls; `tsb-dm`/`cli/dm-by-name.js` is
the only place the combined, single-result resolve-and-send primitive is exposed today.

### Channel and thread reads

Default: available locally when bot has history scopes and is in the conversation.
Pass `--as-user` (CLI) or `asUser:true` (stdio and local HTTP MCP) to read as the locally
authorized human instead; that also covers their own DMs (`D…`) and group DMs (`G…`)
using the user token's `channels:history`, `groups:history`, `im:history` and
`mpim:history` scopes. Use the conversation ID for DMs and group DMs
(see `cli/channels.js --types "public_channel,private_channel,mpim,im"`).
The bot can only read a group DM it is a member of (`mpim:history`).

Use:

```bash
node cli/query.js --channel "#deploys" --limit 20 --json
node cli/thread.js --channel "#deploys" --thread-ts "123.456" --json
node cli/query.js --channel G0123ABCD --as-user --limit 20 --json
node cli/thread.js --channel D0123ABCD --thread-ts "123.456" --as-user --json
```

Remote Slackbot MCP has no user token, so `asUser` is not accepted there. It can expose reads only if the tool is in `slackbotMcp.allowedTools`
and the channel is in `remote.readableChannels`.

### Search

Default: off unless `SLACK_USER_TOKEN` exists.

Use:

```bash
node cli/search.js --query "from:@someone deploy" --json
```

Turn off: remove `SLACK_USER_TOKEN`. Remote Slackbot MCP never exposes search.

### List my channels

Default: off unless `SLACK_USER_TOKEN` exists.

Use:

```bash
node cli/channels.js --json
node cli/channels.js --types "public_channel,private_channel,mpim,im" --json
```

MCP: `slack_list_channels` (`core/channels.js`'s `listMyChannels`). Uses Slack's
`users.conversations`, never `conversations.list` — the former only ever returns conversations the
*token's own user* already belongs to, so it can't be used to enumerate the whole workspace (PLAN D41).
`types` defaults to `public_channel,private_channel`; pass `mpim`/`im` explicitly to include group DMs
and 1:1 DMs. Not auto-paginated — pass the returned `response_metadata.next_cursor` back in as
`--cursor` for the next page.

Turn off: remove `SLACK_USER_TOKEN`. Remote Slackbot MCP never exposes this.

**Known gap:** requires the user token's `channels:read`/`groups:read`/`im:read`/`mpim:read` scopes,
which the manifest template and `get-user-token.js` now request but which need a manual
reinstall/re-authorize to take effect live — same outstanding step as "DM as user" above.

### Configured users — `slack_resolve_user` display names (PLAN D55)

Default: on. A `slack-config.json` user entry may carry an optional `displayName`
(Slack's short/display name, e.g. `@DR`) next to `name` and `slackHandle`:

```json
{ "name": "Jane Doe", "slackHandle": "@jane.doe", "displayName": "@JD", "slackUserId": "U0123ABC" }
```

`slack_resolve_user`/`@mention` expansion (`resolveMentions`) match `name`/`slackHandle`/
`slackUserId` first, unchanged — `displayName` is only consulted as a **fallback**, so a
person can never be shadowed by a colleague whose display name happens to match. Two
configured users sharing a `displayName` refuses with `error:"ambiguous-user"` and lists
both, same "never guess" rule as D20/D50/D51 — it never picks one. Still config-file-only,
synchronous, zero network calls, same as before this.

### Live directory lookup (PLAN D50)

Default: on whenever `SLACK_BOT_TOKEN` exists — this is a separate capability from
`slack_resolve_user` (above, under "Configured users"), which stays config-file-only,
fast, and deterministic, and is unaffected by any of this.

Use:

```text
slack_lookup_user { "query": "U0123ABC" }                       -> users.info
slack_lookup_user { "query": "jane.doe@example.com" } -> users.lookupByEmail
slack_lookup_user { "query": "@john.smith" }                    -> paginated users.list, matched
slack_lookup_user { "query": "Jane Doe", "mode": "name" }     -> same directory search
```

```bash
node cli/lookup-user.js --query U0123ABC --json
node cli/lookup-user.js --query jane.doe@example.com --json
node cli/lookup-user.js --query @john.smith --as-user --json   # SLACK_USER_TOKEN instead of the bot token
node cli/lookup-user.js --query "Jane Doe" --mode name --include-email --json
```

Resolves a workspace member who is **not** necessarily in `slack-config.json`, via a
live Slack API call. **The CLI above still defaults to the shared bot token**, `--as-user`
switches to `SLACK_USER_TOKEN` — unchanged, same posture as every other `--as-user` CLI
command. **The MCP tool `slack_lookup_user` is different: it defaults to the human
(`tokenSource:"user"`) since D60**, matching D47's `slack_post`/`slack_reply`/`slack_dm`
reasoning (a bot-token call is invisible to/untraceable to whoever triggered it on a
shared install) — pass `tokenSource:"bot"` to use the shared bot token instead. Either
way it's always explicit, **never a silent fallback** between the two (D51/D60), and
every successful result echoes back which one actually answered (`tokenSource` in the
response). `mode` defaults to `"auto"`: a
`U.../W...`-shaped query goes to `users.info`, an email-shaped query goes to
`users.lookupByEmail`, and anything else searches the directory for an exact (normalized
— one leading `@` stripped, trimmed, case-insensitive) match against the Slack handle,
`profile.display_name`, and real name. Deleted users and bots are excluded by default.
More than one match refuses with `error:"ambiguous-user"` and lists every match — it
never guesses, since Slack does not guarantee a handle is globally unique. Email is
omitted from the result unless `includeEmail:true`, to minimize unnecessary PII exposure.
`core/directory.js`'s `users.list` walk is cached in memory **per token** for
`directoryLookup.cacheTtlMs` (`slack-config.json`, default 10 minutes) — a bot-token
cache and a user-token cache are naturally independent since the cache key is the token
itself — and a failed page is never cached, so a `missing_scope` error is visible on the
very next call, not silently repeated for the whole TTL window.

**The walk caps out at 250 pages (50,000 members), found live to matter (PLAN D69)** —
a real company's workspace had 5,144 members, and the original 20-page (4,000-member)
cap silently stopped the walk before reaching a real, eligible member who was findable
by direct ID but not by name/handle search, with no error to explain why. If a name/
handle search genuinely exhausts even the new cap, `searchDirectoryByHandleOrName`'s
`user-not-found` result now carries `truncated:true` so that's distinguishable from a
real absence, rather than looking identical to one.

Turn off: remove the token the call would use, or avoid calling the tool.
`slack_doctor`'s `directoryLookup.ready` reports whether the bot token is present (never
the scope set — that's only discoverable from a real `missing_scope` response at call
time).

**Local-only**, same posture as `slack_list_channels`/`slack_search` — an unrestricted
directory search is a workspace-enumeration primitive the same way unrestricted
`resolveUser` was before D20, so it is absent from `mcp/tools.remote.js`'s import graph
entirely (checked by `test/http.test.js`), not just disabled by a flag.

**Never writes to `slack-config.json`.** A lookup is read-only by construction —
`core/directory.js` has no `configPath` parameter at all, and does not import
`core/config-write.js` (checked by `test/directory.test.js`). If "save this person to my
config" support is added later, it must be a separate, explicit, user-confirmed step
through the existing secure config-write path — never automatic.

**Known gap:** requires `users:read` (and `users:read.email` for email lookup) on
**whichever token** (`bot` or `user`) is selected for a given call — Slack scopes work
identically for both token types. The manifest template and `get-user-token.js`'s
`USER_SCOPES` now request both on **both** scope lists (D51). **Live-verified** (2026-10-26)
against the real workspace: `users.info`, `users.list`, and `users.lookupByEmail` all
succeed with both `tokenSource:"bot"` and `tokenSource:"user"`.

### Slack permalinks (PLAN D72)

Default: available locally. Any tool that addresses one message or thread
(`slack_get_thread`, `slack_query_messages`, `slack_reply`, `slack_react`/`slack_unreact`
and their `_as_user` forms, `slack_update_message`/`slack_delete_message` and their
`_as_user` forms, `slack_upload_file`/`slack_upload_file_as_user`, `slack_call`, `slack_pin`,
`slack_bookmark`) accepts an optional `link` — a message permalink such as
`https://<workspace>.slack.com/archives/C0123ABCD/p1793337025613279[?thread_ts=…]` — instead of a
hand-split channel ID and dotted timestamp. A link to a reply resolves the *thread root* for
thread arguments and the reply's own timestamp for message arguments. An explicit
`channel`/`ts`/`threadTs` always wins over the link. `slack_resolve_link` parses a link offline and
returns the parts plus `workspaceDomain`.

The link's workspace is **not** checked against the active account: on a multi-account install,
confirm the link's domain matches the account before acting (the account argument/`--company` is
what selects the workspace). Only `https://*.slack.com` and `*.slack-gov.com` links are accepted.
CLI: `--link` on `cli/thread.js`, `reply.js`, `react.js`, `query.js`, `update.js`, `delete.js`.

### Huddles and call cards (PLAN D72)

**What Slack does not offer:** there is no API to start, join, record, transcribe or end a
huddle, and no scope that grants one. Nothing in this repo claims otherwise.

**What it can do:**
- `slack_huddle_status` — who is in a huddle right now, from each user's `huddle_state`
  (`users.info`, `users:read`). Pass `userIds` and/or a `channel` (members checked, capped by
  `limit`, truncation reported). Read-only; `tokenSource` is echoed.
- `slack_call` (`calls:write`, `calls:read`; user token) — Slack's Calls API. Slack does not host
  the call; `start` registers one that lives elsewhere and posts it as a native call card
  (participant list, Join button, duration). Give `joinUrl` for an existing Meet/Zoom/Teams link,
  or omit it for a fresh Jitsi room (`calls.jitsiBaseUrl` in `slack-config.json` points it at a
  self-hosted Jitsi; the public `meet.jit.si` may require a login to *host*). `update`, `end`
  and `info` manage it. If registering succeeds but posting fails (e.g. not in the channel) the
  result keeps the `callId` instead of orphaning the call. Non-partner apps normally start calls
  from a slash command; the `calls.add` path used here was unit-tested but **not yet exercised
  against a live workspace** (see TODO.md).
- `huddleWatch` (listener, **off by default**) — set `huddleWatch.enabled:true` and subscribe to
  the `user_huddle_changed` bot event. Only the watched users (`huddleWatch.userIds`, default the
  owner) are tracked, in memory. The listener emits `huddle-started` / `huddle-ended` to the
  caller's `onClassified` queue; with `huddleWatch.promptRecap:true` it also DMs the owner once
  when their huddle ends, saying plainly that Slack provides no audio or transcript and asking
  them to paste notes for a recap.

### Canvases (PLAN D72)

`slack_canvas`, one action-based tool, user token (`canvases:write`; `canvases:read` and
`files:read` for `read`). `create` (standalone with `title`, or the channel canvas with
`channelId`), `edit` (`insert_at_end` default, `insert_at_start`, `insert_after`, `insert_before`,
`replace`, `delete`; section operations need `sectionId`, found with `sections`), `share`
(read/write to channels or users), `sections`, `read` (the canvas as text) and `delete`.
`delete` is permanent for everyone it is shared with, so it is refused without `confirm:true`
(`confirm-required-to-delete-canvas`, returning the canvas ID to show the human); `dryRun`
previews every write.

### Pins and bookmarks (PLAN D72)

`slack_pin` (`add` / `remove` / `list`; `pins:write`, `pins:read`) and `slack_bookmark`
(`add` / `list` / `edit` / `remove`; `bookmarks:write`, `bookmarks:read`) act as the locally
authorized human. Bookmarks accept `http(s)` URLs only. Both are visible to the whole
conversation, so only change them on request.

### Reminders (PLAN D72)

`slack_reminder` (`add` / `list` / `complete` / `delete`; `reminders:write`, `reminders:read`).
User token only — Slack does not let a bot own a reminder. `time` accepts ISO 8601, a Unix
timestamp, seconds from now (converted to an absolute time, lifting Slack's 24h limit), or
natural language ("tomorrow at 9am"); times in the past or over 365 days out are refused.
Reminding **another** user (`userId`) refuses without `confirm:true`, because it appears in
their Slackbot DM under your name.

### User groups (PLAN D72)

`slack_usergroup_lookup` finds a group by handle, name or ID and returns its mention string
(`<!subteam^ID>`), optionally with member IDs (`usergroups:read`). More than one exact match
refuses with `ambiguous-usergroup`; partial matches are listed; member expansion is limited to
5 groups. Either token works (`tokenSource`, default `user`, echoed).

### Reading files and canvases (PLAN D72)

`slack_file` (`files:read`): `info` (metadata; the private URL is not echoed), `list`
(optionally per `channel`/`userId`/`types`) and `read`. Text, code and canvases come back inline
(HTML converted to text, truncated to `maxChars`, default 20000); anything else is saved under
`<install home>/downloads/` (0700 dir, 0600 file, sanitized name) and returned as `localPath`.
Safeguards: downloads go only to `https://*.slack.com`, redirects are never followed (the bearer
token is not replayed, and a redirect is how Slack answers a missing scope — reported as
`file-download-not-authorized-check-files-read-scope`), and files over 5 MB are refused — enforced
while streaming (a `Content-Length` over the cap is rejected before reading, and the body read
stops at the cap), so a response that lies about its size cannot be buffered whole. The file ID
from the API response must be plain alphanumerics (`invalid-file-id-in-response` otherwise), the
target must resolve inside the downloads directory, and bytes are written to an exclusive temp file
then renamed over the target, so a planted symlink is replaced rather than followed. A
message's `files[].id` (from `slack_get_thread` / `slack_query_messages`) is the file ID.

### Status, presence and Do Not Disturb (PLAN D72)

`slack_set_status` (text ≤ 100 chars, emoji, `expiresInMinutes`, or `clear`;
`users.profile:write`), `slack_set_presence` (`auto` / `away`; `users:write`) and `slack_dnd`
(`snooze` 1–1440 minutes / `end` / `info`; `dnd:write`, `dnd:read`). User token only; these
change how you appear to everyone, so only on request.

### Running any local tool from the shell (PLAN D72)

`cli/tool.js <tool> --args '<json>' [--company <alias>] [--dry-run] [--json]` (also `tsb-tool`
from a global install; `--list` prints every tool). It calls the same handler and the same
argument validation as the MCP server, against the account chosen by `--company` (or the
registry default), so the CLI cannot behave differently from MCP.

### Identity and visibility for the D72 tools

All writes (`slack_call`, `slack_canvas`, `slack_pin`, `slack_bookmark`, `slack_reminder`,
`slack_set_status`, `slack_set_presence`, `slack_dnd`) use `SLACK_USER_TOKEN` and fail with
`user-token-required` if it is absent — they never fall back to the bot. None of them is in
`mcp/tools.remote.js` (the hosted profile has no user tokens, D20). The MCP `initialize`
instructions tell agents that these actions are visible to others, must be requested for that
specific purpose, and that huddles cannot be started, joined or recorded.

**Scope changes need a reinstall:** the manifest template and `get-user-token.js` now request
the scopes above. Existing tokens keep the scopes they were minted with, so re-run
`npm run get-user-token` for each account (and reinstall the app) before these tools work; a
missing scope surfaces as Slack's `missing_scope`.

### Reading reactions (PLAN D73)

`slack_reactions` (`reactions:read`, **user and bot tokens**; local MCP only) is the read side of
`slack_react` / `slack_unreact`. `action:"get"` returns who reacted with which emoji on one
message (`channel` + `ts`, or a message `link`), optionally narrowed to one `emoji` (colons and
skin-tone suffixes tolerated). `action:"list"` returns the messages a user has reacted to
(default: the token's own user; `userId` for someone else's), with text truncated to 200
characters, `count` (default 20, max 100) and a `nextCursor`; file and file-comment reactions are
not reported. `tokenSource` defaults to `user`; `bot` is explicit, never a fallback, and the source
used is echoed back. The bot only sees conversations it is a member of. Needs a re-minted user
token and a reinstall to carry the new scope (a missing scope surfaces as `missing_scope`).
Reacting *to* reactions is a separate, deferred idea — see TODO.md "Decision Pending".

### Scheduling

Default: available locally.

Use:

```bash
node cli/schedule.js --channel "#deploys" --text "standup" --post-at "2026-09-11T09:30:00+05:30" --json
node cli/scheduled.js --channel "#deploys" --json
node cli/unschedule.js --channel "#deploys" --scheduled-message-id Q123 --json
```

Remote Slackbot MCP does not expose scheduling.

### Human ask and approval

Default: local only.

Use:

```bash
node cli/ask.js --user U0123ABC --question "Deploy now?" --kind approval --json
node cli/ask.js --user U0123ABC --question "Which branch?" --kind question --capture-mode poll --json
```

Approval buttons require the Socket Mode listener. Free-text questions can use listener
or poll mode.

Remote Slackbot MCP never exposes ask/approval.

### Socket Mode listener

Default: off until started.

Requires:

- `SLACK_BOT_TOKEN`
- `SLACK_APP_TOKEN`
- `owner.slackUserId` in `slack-config.json`

Use:

```bash
node cli/listen.js
```

Daemon mode:

```bash
node cli/daemon.js start --json
node cli/daemon.js status --json
node cli/daemon.js logs --lines 80
node cli/daemon.js stop --json
```

Turn off:

```bash
node cli/daemon.js stop --json
```

### HTTP Events API and slash commands

Default:

```json
"http": { "enabled": false, "port": 8917, "verifySlackSignatures": true },
"slashCommands": { "enabled": false, "outputModeCommand": "/outputmode" }
```

Enable in `slack-config.json`:

```json
"http": { "enabled": true, "port": 8917, "verifySlackSignatures": true }
```

Start:

```bash
npm run http -- --json
```

Endpoints:

```text
GET  /webhook
POST /webhook
POST /slack/events
POST /slack/commands
POST /mcp
```

Slack cannot reach `localhost`; use a public HTTPS tunnel or deployed host for Slack
Event Subscriptions and slash commands.

Turn off:

```json
"http": { "enabled": false, "port": 8917, "verifySlackSignatures": true }
```

### Output mode

Default:

```json
"outputMode": "medium"
```

Values:

```text
low
medium
high
```

Use locally:

```bash
node cli/output-mode.js low --json
node cli/output-mode.js medium --json
node cli/output-mode.js high --json
```

Slack slash command `/outputmode` requires slash commands to be enabled and configured
in the Slack app.

### Progress updates

Default: available locally.

Use:

```bash
node cli/progress.js start --channel "#deploys" --label "Deploy" --detail "starting" --json
node cli/progress.js update --channel "#deploys" --ts "123.456" --label "Deploy" --status running --detail "tests passed" --json
node cli/progress.js finish --channel "#deploys" --ts "123.456" --label "Deploy" --detail "released" --json
```

Text verbosity follows `outputMode`.

Remote Slackbot MCP does not expose progress mutation.

### File/attachment uploads

Default: available locally when the relevant token has `files:write`.

Use:

```bash
node cli/upload.js --file-path ./screenshot.png --channel "#deploys" --json
node cli/upload.js --file-path ./recording.mp4 --channel "#deploys" --thread-ts "123.456" --as-user --title "Before/after" --json
```

MCP: `slack_upload_file` (bot), `slack_upload_file_as_user` (user token). Uses Slack's
current `files.getUploadURLExternal` → raw `POST` → `files.completeUploadExternal`
flow — the old `files.upload` is deprecated. `--thread-ts` shares the upload straight
into a thread, e.g. evidence under an MR announcement posted by the `slack-bridge`
skill's push-mr-to-slack workflow.

Turn off: remove `files:write` from the relevant token. Local-only for two reasons —
the usual token-identity one, and because `filePath` reads an arbitrary local file, a
primitive that must never be exposed remotely. Remote Slackbot MCP never exposes this.

### File deletion

MCP `slack_delete_file` and `cli/delete-file.js` call Slack's `files.delete`
for one exact Slack file ID. **This deletes the file from all its shares, not just
one channel or thread**, and Slack may refuse deletion based on ownership or workspace
policy. Obtain explicit authorization for that exact file and its workspace before
setting `confirm: true` or `--confirm`; the command refuses real calls without it.
Deleting a message is a different operation and does not necessarily delete its file.

The local CLI and MCP require `fileDeletion.enabled: true` in the selected account's
`slack-config.json` before any real deletion. This defaults to false; dry runs remain
available. Confirmed attempts record an intent in `local_file_audit` before calling
Slack and then record the result; if an audit intent cannot be written, deletion is
refused. An unfinished `pending` entry indicates an operation whose outcome must be
checked manually. Local audit records the configured owner, not a verified caller.

Both local surfaces default to the locally authorized user token; `viaBot: true` or
`--via-bot` selects the bot explicitly, with no fallback. `files:write` is required;
`files:read` is separately needed for Slack's `files.info` to inspect file metadata and
shares, and is not added automatically; the bridge does not currently implement that
inspection API. Inspect manually or by another authorized method. If shares cannot be inspected, do not assume
the file is shared only in the target thread. The local multi-account MCP daemon accepts
its usual `account` argument; the CLI accepts `--account <alias>` and otherwise uses
the registered default. Check the workspace and token identity before acting.

```bash
node cli/delete-file.js --account work --file-id F123 --dry-run --json
node cli/delete-file.js --account work --file-id F123 --confirm --json
```

The hosted Slackbot MCP profile can expose `slack_delete_file` only when the tool is
explicitly listed in `slackbotMcp.allowedTools`, `exposeWriteTools` is enabled, Slack
identity authentication is in use, and the tenant's `remote.deletableFiles` grants the
exact file ID to the authenticated user and workspace, e.g.
`[{"fileId":"F123","userId":"U123","teamId":"T123"}]`.
Grants are empty by default. The hosted profile uses its tenant bot token, not a user
token, and Slack may still deny the deletion. This grant authorizes deletion of the file
everywhere, not merely in a configured channel. Authorized and denied calls that pass
tool/schema validation are recorded in
`remote_file_audit` with file ID and principal; normal remote rate limits apply. Remove
the grant when it is no longer needed. The remote schema does not accept `viaBot`.
For enterprise-only principals, `teamId` may be the enterprise ID when Slack provides
no team ID; multi-tenant mode still requires a registered team ID.

A dry run only previews the request; it does not check Slack permissions or delete
anything. File deletion has automatic retries disabled: a network failure may leave
`outcomeUnknown: true`, so inspect the file before retrying instead of assuming failure.
To read recent local and remote file audit records for a registered account from the
repository root, replace `work` with the desired account alias:

```bash
node --input-type=module -e 'import {loadAccountContext} from "./core/accounts.js"; import {queryLocalFileAudit} from "./core/local-file-delete.js"; import {queryRemoteFileAudit} from "./core/remote-audit.js"; const c=loadAccountContext("work"); if (!c.ok) throw new Error(c.error); console.log(JSON.stringify({local:queryLocalFileAudit({dbPath:c.dbPath}),remote:queryRemoteFileAudit({dbPath:c.dbPath})},null,2))'
```

### App Home

Default: enabled in manifest template; publishing happens when users open the Home tab
through the Socket Mode listener.

Manual test:

```bash
node cli/home.js --user U0123ABC --dry-run --json
```

Remote Slackbot MCP does not expose App Home publishing.

### Agent sessions

Default:

```json
"agentSessions": { "enabled": false, "autoCreateSession": false, "provider": "none" }
```

Enable only when an agent/session orchestrator is ready:

```json
"agentSessions": { "enabled": true, "autoCreateSession": false, "provider": "openacp" }
```

Manual local record:

```bash
node cli/agent-session.js create --channel C0123 --thread-ts "123.456" --kind review-request --json
```

List recorded sessions (any kind — both this section's manual records and live ACP
sessions below share the same table):

```bash
node cli/agent-session.js list [--status active|closed|created] [--kind acp-session] [--limit 20] [--json]
```

Remote Slackbot MCP does not expose agent-session creation or listing.

**Not the same thing as ACP agent sessions** (README's "ACP agent sessions — a Slack
thread is a live session" section, PLAN D23–D27) — that feature reuses this same
`agentSessions` config block and the same `agent_sessions` table (via its `metadata`
column), but for a different purpose: a live, two-way ACP connection to a real coding
agent, gated by `agentSessions.allowedUsers` (D24) and started via `/agent-session
start`, an @mention with `agentSessions.mentionKeyword`, or a message shortcut — not
this section's manual local-record-only `cli/agent-session.js create`.

### OpenACP adapter

Default:

```json
"openacp": {
  "enabled": false,
  "adapterPackage": "@openacp/slack-adapter",
  "autoCreateSession": false
}
```

This is a dormant integration check only. Enabling it attempts to load the configured
adapter package; it does not add a hard dependency or change bridge behavior by itself.

### Slackbot MCP Client

Default:

```json
"slackbotMcp": {
  "enabled": false,
  "serverKey": "team-slack-bridge",
  "url": "",
  "authType": "slack_identity_auth",
  "authProviderKey": "",
  "exposeWriteTools": false,
  "allowedTools": [],
  "rateLimitPerMinute": 30,
  "tenancy": { "mode": "single" }
}
```

Enable only when:

- HTTP listener is enabled.
- `/mcp` is available on a public HTTPS URL.
- `SLACK_SIGNING_SECRET` is present; `/mcp` always verifies Slack signatures when enabled.
- Slack app has `mcp:connect`.
- Slack app manifest includes `mcp_servers`.
- `authType` is `slack_identity_auth`; actionable bridge tools require `_meta.slack`.
- `remote.postableChannels` and/or `remote.readableChannels` are intentionally set.

Example:

```json
"http": { "enabled": true, "port": 8917, "verifySlackSignatures": true },
"slackbotMcp": {
  "enabled": true,
  "serverKey": "team-slack-bridge",
  "url": "https://bridge.example.com/mcp",
  "authType": "slack_identity_auth",
  "authProviderKey": "",
  "exposeWriteTools": true,
  "allowedTools": ["slack_doctor", "slack_post", "slack_reply"],
  "rateLimitPerMinute": 30
},
"remote": {
  "postableChannels": ["C0123ABC"],
  "readableChannels": []
}
```

Remote-safe tools are structurally limited to:

```text
slack_post
slack_reply
slack_react
slack_update_message
slack_delete_message
slack_query_messages
slack_get_thread
slack_resolve_user
slack_doctor
```

Risky local tools cannot be enabled remotely by config.

Actionable remote calls are audited in `.ledger.sqlite` and rate-limited per Slack
caller. Remote post/reply require an `idempotencyKey`; remote update/delete only touch
messages that the same Slack caller created through the remote MCP path.

**Tenancy mode (`slackbotMcp.tenancy.mode`, PLAN D53/D54 — the multi-tenancy
roadmap, ROADMAP.md).** `"single"` (default) behaves exactly as this whole section
describes — one deployment, one workspace, unchanged. `"multi"` is a real, working
opt-in profile now: a Slack-signed `team_id` resolves to that tenant's own
isolated `env`/`config`/`dbPath` (`core/tenant-store.js`), never any other
tenant's — provision one with `node cli/tenants.js add <teamId>`, then run
`cli/setup.js init` against the printed home directory, same two-step pattern as
the local-only account registry (D21). An unregistered `team_id` refuses clearly
rather than silently falling back to anything. Still outstanding: a live run
against a real public `/mcp` endpoint with two real companies' workspaces
(ROADMAP.md's step 3) — covered by unit/adversarial tests today, not yet by a
live one.

```bash
node cli/tenants.js add TACME --enterprise-id E0ACME   # prints the home dir to run setup.js init against
node cli/tenants.js list
node cli/tenants.js remove TACME

# equivalent from a global npm install (package.json's bin):
tsb-tenants add TACME --enterprise-id E0ACME
tsb-tenants list
tsb-tenants remove TACME
```

`tenants.json` (next to `accounts.json`/`repos.json` in `TSB_HOME`) maps each
`team_id` to a home directory only — never a token or any other secret. Each
tenant's own `.env`/`slack-config.json` inside that home dir is what actually
holds its credentials and `slackbotMcp.allowedTools`/`remote.*` settings,
written `0600` and self-healing (D44) exactly like today's single-tenant
`TSB_HOME`.

**Installing the app into a brand-new workspace (PLAN D56).** `cli/tenants.js add`
only registers a home directory — getting a real bot token into it for a workspace
this install has never touched before needs Slack's Public Distribution switched on
for the app (`api.slack.com/apps` → Manage Distribution), since two unrelated Slack
orgs are never automatically allowed to share one app install. Once that's on:

```bash
# Prepare an isolated directory and private .env with the app client ID and
# client secret first. Replace the example workspace and app IDs below.
target="$HOME/.team-slack-bridge/tenants/TACME"
node get-workspace-token.js --home "$target" --expected-team-id TACME --expected-app-id A123ABC

# equivalent from a global npm install:
tsb-get-workspace-token --home "$target" --expected-team-id TACME --expected-app-id A123ABC
```

`get-workspace-token.js` is `get-user-token.js`'s bot-token counterpart — same local
HTTPS listener (`core/local-tls.js`, below), reads the requested bot scopes straight
from `config/slack-app-manifest.template.json` so there's one source of truth, and
writes `SLACK_BOT_TOKEN` to the specified home's `.env` after checking both IDs.
Starting in 0.1.36 all three flags are required. The installer refuses to replace
an existing bot token. Register the verified home separately with `cli/tenants.js`.
Open the printed authorize URL in a browser logged into the *target* workspace, not
this one.

**Local HTTPS for the OAuth callback (PLAN D56).** Both `get-user-token.js` and
`get-workspace-token.js` run their one-time local OAuth-redirect listener over
`https://localhost:8917/callback`, not `http://`, because Slack's Public
Distribution checklist does not exempt a `localhost` redirect URL from its "Use
HTTPS" requirement the way Socket Mode exempts every other feature's request URL.
`core/local-tls.js` generates a self-signed cert for `localhost`/`127.0.0.1` on
first use via the system's own `openssl` (`node cli/tls.js generate`, or
`tsb-tls generate` from a global npm install — no new dependency) — **not** Let's
Encrypt, which can only certify a domain it can verify ownership of over the public
internet, and `localhost` isn't one. Expect a one-time browser "not private"
warning for the self-signed cert; set `SLACK_LOCAL_TLS_CERT`/`SLACK_LOCAL_TLS_KEY`
in `.env` to point at [mkcert](https://mkcert.dev)'s output instead if you want to
skip it entirely.

### Local MCP daemon + multi-account (PLAN D21/D22)

Local-only, separate from `slackbotMcp` above — not signature-gated and not restricted
to the hosted profile's explicitly allowed tools. Hosted file deletion has a separate,
opt-in file/user/workspace grant (D72).

Default:

```json
"localMcpDaemon": { "enabled": false, "port": 8918, "accountMode": "single" }
```

Enable to let multiple AI coding harnesses share one running server (binds
`127.0.0.1` only, hardcoded) instead of each spawning their own stdio `mcp/server.js`:

```bash
node cli/mcp-daemon.js start|stop|restart|status|logs
```

The daemon is native-MCP-client-only: it requires `Content-Type: application/json` and
rejects browser `Origin` requests before parsing MCP, so a random web page cannot issue a
CORS-simple blind write to `127.0.0.1`. Request bodies are capped at 1 MiB. This is still
a powerful local surface — do not point untrusted native processes at it.

`accountMode: "single"` (default) behaves exactly like the stdio server — any
`account` argument naming a non-default account is rejected with a clear error, not
silently ignored. `accountMode: "multi"` additionally resolves an optional `account`
argument per tool call against `~/.team-slack-bridge/accounts.json`:

```bash
node cli/accounts.js add work --home ~/.team-slack-bridge-work
node cli/accounts.js list
node cli/accounts.js set-default work
node cli/accounts.js remove work
```

Each account is its own home directory with its own `.env`/`slack-config.json`/
`.ledger.sqlite` (run `TSB_HOME=<home> node cli/setup.js init` once per account to
populate it). Absent `accounts.json` entirely, every account-aware code path
synthesizes a single `"default"` account pointing at today's `TSB_HOME` — this feature
is fully opt-in and changes nothing for an existing single-account install.

**`cli/accounts.js set-default <name>` applies to the plain stdio `mcp/server.js` and
every `cli/*.js` command too, not just this daemon's `"multi"` mode (PLAN D66).**
Before D66, only this daemon's `"multi"` mode and the account-aware functions
(`cli/accounts.js`, `cli/dm-by-name.js`) consulted the registered default — a bare
`mcp/server.js`/CLI command read raw `TSB_HOME` directly, with no knowledge of
`accounts.json` at all. `cli/context.js` (shared by both) now resolves through the same
registry, so one default applies everywhere. A long-running `mcp/server.js` process
resolves its account once at startup — switching the default needs that connection
restarted to take effect. **This daemon has the same restart requirement, found during
a review (D68)**: `defaultAccount` (used by this daemon's own `GET /mcp` status response
and by `"single"` mode's account-mismatch check) and this daemon's own per-account
context cache are both captured/populated once, the first time each is touched after
daemon startup — a `set-default` run against a *running* daemon has no effect until it's
restarted (`node cli/mcp-daemon.js restart`), exactly like the stdio case above.

### Away mode — approve your own local session from Slack (PLAN D34–D40)

Default: off (no `.away` flag file — hooks return immediately and prompting stays local).

Routes a session **you** started in your own terminal to Slack, so the laptop can be left
alone. This is the complement to ACP agent sessions, and the distinction matters:

| | Who starts it | How permissions reach Slack | Per-harness config |
| --- | --- | --- | --- |
| **ACP agent sessions** | the bridge, from Slack | in-process `onPermissionRequest` | none |
| **Away mode** | you, in your terminal | harness hook / plugin | written once by the installer |

A session the bridge did not spawn can never be adopted into ACP mid-way (D34): ACP
installs its permission callback at spawn, when the bridge owns the agent's stdio.

#### Setup

```bash
node cli/hooks-install.js claude   [--global|--project <dir>] [--json]
node cli/hooks-install.js opencode [--project <dir>] [--json]
```

Writes the harness's own config for you. For Claude Code it **merges** into
`.claude/settings.json` — safe alongside unrelated hooks you already have, and idempotent,
because it replaces only entries whose command contains `tsb-hook`. For OpenCode it writes
a small stub to `~/.config/opencode/plugins/tsb-away.mjs` re-exporting the packaged plugin.

Then toggle away mode whenever you like:

```bash
node cli/away.js on [--timeout-seconds 3600] [--max-continuations 3] [--json]
node cli/away.js status --json
node cli/away.js off
```

#### Policy lives in the bridge, not the harness (D40)

Adapters register for **all** tools and `core/away-policy.js` decides what to gate. Every
knob is read fresh from `TSB_HOME` on each invocation, so all of it takes effect
**mid-session with nothing to restart**:

| Knob | Where | Default |
| --- | --- | --- |
| on / off | `<TSB_HOME>/.away` via `cli/away.js` | off |
| which tools are gated | `slack-config.json` → `awayMode.gatedTools` | `Bash`, `Edit`, `Write`, `NotebookEdit` |
| ask timeout | `awayMode.hookTimeoutSeconds` | 300 |
| continuation cap | `awayMode.maxContinuations` | 3 |

`normalizeToolName` absorbs naming differences (Claude `Bash`/`Edit`, OpenCode
`bash`/`edit`), so one `gatedTools` list is correct for every harness.

#### What each event does

| Intent | Claude Code | OpenCode |
| --- | --- | --- |
| Gate a tool call | `PreToolUse` → Approve/Deny buttons | `tool.execute.before` → throw on deny |
| Ask what's next | `Stop` → free-text reply; `done`/`stop`/empty lets it stop | `session.idle` |
| Autocompact | `PreCompact` — informational only (D38) | `experimental.session.compacting` |
| Idle / waiting pings | `Notification` — fire-and-forget | — |

The `PreToolUse` DM names the tool, the cwd, and — when a subagent made the call — its
`agent_type`/`agent_id`, so parallel agents stay distinguishable on your phone.

#### ⚠️ The fail mode differs by harness (D39)

| Harness | On timeout / listener down / internal error |
| --- | --- |
| **Claude Code** | **defers** — no output, exit 0, falls through to the normal local prompt |
| **OpenCode, Codex, Gemini, anything unknown** | **denies** — the only signal available is `throw` |

Claude Code documents a third state ("exit 0 with no output means the hook has no decision
to report, so the tool call continues through the normal permission flow"). OpenCode has no
equivalent: throwing is a hard deny and there is no "ask locally instead". So a transient
network blip degrades to a local prompt on Claude and kills the turn on OpenCode. Unknown
harnesses default to **deny**, because a dead turn is recoverable and a silent approval
while nobody is watching is not. Nothing is ever silently approved on any harness.

#### Requirements and gotchas

- **The Socket Mode listener must be running** for approval buttons — a click is never
  visible to a poll. The hook preflights the daemon and fails fast rather than waiting out
  the full timeout.
- **The hook must resolve the same `TSB_HOME` as the daemon.** A mismatch means two
  different `.ledger.sqlite` files and every ask silently times out.
- **Hook `timeout` must exceed `awayMode.hookTimeoutSeconds`** or the harness cancels the
  hook mid-ask and the tool call proceeds ungated. The installer writes 330 against the
  default 300; raise both together.
- OpenCode loads plugins at startup, so plugin *code* changes need a restart — policy
  changes do not.
- **Not yet verified end-to-end.** `session.idle` on OpenCode is handled by throwing to
  signal "continue with this instruction", which is unproven — OpenCode documents
  `throw` for `tool.execute.before`, and whether an event handler can steer a session
  the same way has not been tested. Treat OpenCode's Stop equivalent as experimental.

Away mode makes whoever can DM the bot as the owner the permission authority for that
session. It reads `config.owner.slackUserId` only; the `agentSessions` allowlists
(`allowedUsers` D24, `allowedControllers` D31) deliberately do not grant it.

### Database retention — archive and prune old rows (PLAN D63)

Default: off (nothing prunes `.ledger.sqlite` on its own — this is a manual/scheduled
command, not an automatic background job).

`.ledger.sqlite` accumulates rows forever across `ledger`, `asks`, `agent_sessions`,
`remote_audit`, `local_audit`, `bot_send_tracking`, `dm_channels`, `directory_people`,
and `mpim_conversations` — nothing
previously pruned any of them, so a long-running install's database file only grows.

Use:

```bash
node cli/archive.js export [--before <ISO date>] [--dry-run] [--json]
tsb-archive export [--before <ISO date>] [--dry-run] [--json]   # global npm install
```

`core/archive.js`'s `archiveOldData()`: for every one of those tables, rows older than
the cutoff (default `startOfCurrentMonth()` — midnight on day 1 of the current month,
so only the current month's data stays live) are first exported to a gzipped JSON file
under `<TSB_HOME>/archives/`, written `0600` (same posture as every other local file
holding real identifiers, D44), and only *then* deleted from the live tables — a failed
export never deletes anything, worst case is re-running later. After deleting, it runs
`VACUUM`, since SQLite's `DELETE` alone never shrinks the file on disk; without it the
database would stay the same size forever even with every old row gone. Running it
again immediately is a safe no-op (`totalRows: 0`, no file written). `--dry-run` reports
exactly what would be archived/deleted without touching the database or filesystem.

`--before` overrides the default cutoff with any ISO-8601 timestamp, for a tighter or
looser retention window than "keep the current month." Safe to put on a schedule the
same way `cli/daemon.js start` already is — e.g. a monthly cron entry:

```
0 3 1 * * TSB_HOME=/path/to/home node /path/to/cli/archive.js export --json >> /path/to/archive.log 2>&1
```

Turn off: don't run it. There is no config flag to disable, since it is not a
background job in the first place — it only ever runs when something (you, or a cron
entry you set up) explicitly invokes it.

## Health checks

Run:

```bash
node cli/doctor.js --json
npm test
npm pack --dry-run --cache /private/tmp/team-slack-bridge-npm-cache
```

`doctor` reports presence booleans only; it must never print token values.

Every local state file holding a credential or PII (`.env`, `slack-config.json`,
`accounts.json`, `repos.json`) is written `0600` and self-heals that permission on every
write (D44) — if any of these were created before this protection existed, run once:

```bash
chmod 600 ~/.team-slack-bridge/.env ~/.team-slack-bridge/slack-config.json \
  ~/.team-slack-bridge/accounts.json ~/.team-slack-bridge/repos.json
```

## Delegated sessions, multi-account listener, limits (PLAN D74/D75)

- `start session on <person>: <task>` runs on that person's machine after their approval.
  Per-repo grants (`always`/`ask`/`readonly`), owner Stop/Restart/Block, sandboxed agent,
  scrubbed environment. Embedded (one app per person) or network hub (one shared app).
  Config `hub`; CLI `tsb-hub`, `tsb-hub-server`, `tsb-hub-connect`. See `HUB.md`.
- `cli/daemon.js start --all` runs one supervisor serving every workspace; state is under
  `<TSB_HOME>/run/<name>/`; `"listen": false` on an account opts it out.
- `agentSessions.maxConcurrentSessions`, `maxSessionsPerUser`, `idleTimeoutMinutes`,
  `worktrees` (`off|delegated|all`).
- `doctor` reports per-account listener readiness, skipped accounts and hub setup.

