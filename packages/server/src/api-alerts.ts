// Bot liveness alerts as actions (alerts.ts): each an `/api` route and an MCP
// tool: hold_bot, release_bot, dismiss_bot_alert, list_bot_alerts, list_alert_channels,
// create/update/delete/test_alert_channel.
// Secrets go in and never come out: a channel lists `secrets_set`.
import { Schema } from "effect"
import { action, ActionError, type ThroneAction } from "./actions.ts"
import {
  AlertError,
  type AlertSettings,
  type Alerts,
  type BotAlerts,
  type ChannelInput,
  kindForms,
} from "./alerts.ts"

const S = Schema
const optional = Schema.optionalKey
/** A channel's id: a number from a tool, text from a route's path. */
const Id = S.Union([S.Number, S.String])

const toId = (raw: number | string): number => {
  const id = Number(raw)
  if (!Number.isInteger(id) || id <= 0) throw new ActionError("id must be a channel's id", 400)
  return id
}

/** Runs an alerts call, its refusals served with their status. */
const guard = async <T>(run: () => T | Promise<T>): Promise<T> => {
  try {
    return await run()
  } catch (error) {
    if (error instanceof AlertError) throw new ActionError(error.message, error.status)
    throw error
  }
}

const channelFields = {
  name: optional(S.String),
  enabled: optional(S.Boolean),
  config: optional(
    S.Record(S.String, S.String).annotate({
      description:
        "the kind's plain fields (list_alert_channels lists them), the complete set: heartbeat bot, every, on_hold",
    }),
  ),
  secrets: optional(
    S.Record(S.String, S.String).annotate({
      description:
        "the kind's secret fields, write-only: webhook url/signing_secret/authorization; slack and discord webhook_url; heartbeat url/ping_secret. On an update a key left out keeps its value, an empty string clears it",
    }),
  ),
}

const HealthCheck = S.Struct({ name: S.String, url: S.String, json_field: optional(S.String) })

const settingsFields = {
  enabled: optional(S.Boolean),
  push: optional(S.Boolean),
  push_recovered: optional(S.Boolean),
  channels: optional(S.Array(S.Number)),
  down_after: optional(S.Number),
  up_after: optional(S.Number),
  remind_every: optional(S.Number),
  remind_max: optional(S.Number),
  handle_within: optional(S.Number),
  link_base: optional(S.String),
}

export function alertActions(alerts: Alerts): ReadonlyArray<ThroneAction> {
  const draftOf = (args: {
    kind?: string | undefined
    name?: string | undefined
    enabled?: boolean | undefined
    config?: Record<string, string> | undefined
    secrets?: Record<string, string> | undefined
  }): ChannelInput => ({
    kind: args.kind,
    name: args.name,
    enabled: args.enabled,
    config: args.config,
    secrets: args.secrets,
  })
  return [
    action({
      name: "list_bot_alerts",
      description:
        "Bot liveness: each bot's health as throne last saw it (ok, starting, stopped, gone, shell, deaf, unknown), whether it is alerted down and since when, its hold, its alert settings, and the most recent alert deliveries (sent or failed, per channel).",
      method: "GET",
      path: "alerts",
      input: S.Struct({ bot: optional(S.String) }),
      run: ({ bot }) => guard(() => alerts.overview(bot || undefined)),
    }),
    action({
      name: "get_alert_settings",
      description:
        "The defaults for bot alerts: whether they are on, whether throne pushes them to the admin's devices, the channels every bot's alerts go to, and the thresholds in seconds (down_after, up_after, remind_every, remind_max, handle_within) and link_base.",
      method: "GET",
      path: "alerts/settings",
      run: async () => ({ settings: await alerts.settings() }),
    }),
    action({
      name: "update_alert_settings",
      description:
        "Change the defaults for bot alerts; what is not given stays. channels lists the ids of non-heartbeat channels every bot's alerts go to unless the bot says otherwise. down_after: seconds a bot must be down before it alerts (default 120); up_after: seconds it must be back before recovered (60); remind_every: 0 or at least 300; handle_within: how long a chat event may wait (300). push: throne's own push of a bot that is down (also an Inbox card); push_recovered: push its recovery too (off by default: a recovery only closes the down notification).",
      method: "PATCH",
      path: "alerts/settings",
      input: S.Struct(settingsFields),
      run: (args) =>
        guard(async () => ({
          settings: await alerts.updateSettings({
            ...(args as Omit<typeof args, "channels">),
            ...(args.channels ? { channels: [...args.channels] } : {}),
          } as Partial<AlertSettings>),
        })),
    }),
    action({
      name: "list_alert_channels",
      description:
        "List the channels bot alerts go to (webhook, slack or mattermost, discord, heartbeat), with each kind's fields. Secrets are never shown: secrets_set names the ones that are set. throne's own push to the admin's devices is built in (update_alert_settings push).",
      method: "GET",
      path: "alerts/channels",
      run: async () => ({ channels: await alerts.channels(), kinds: kindForms() }),
    }),
    action({
      name: "create_alert_channel",
      description:
        'Add a channel for bot alerts. A webhook POSTs signed JSON (X-Lasso-Signature: sha256=HMAC-SHA256(signing_secret, X-Lasso-Timestamp + "." + body)); slack takes a Slack or Mattermost incoming webhook; a heartbeat is pinged while its one bot is up (a Monicron or healthchecks ping URL), so its monitor goes down with the bot or with throne, and is paused while the bot is stopped or held. Route a non-heartbeat channel with update_alert_settings channels or set_bot_alerts. Try it with test_alert_channel.',
      method: "POST",
      path: "alerts/channels",
      input: S.Struct({ kind: S.String, ...channelFields }),
      run: (args) => guard(async () => ({ channel: await alerts.createChannel(draftOf(args)) })),
    }),
    action({
      name: "update_alert_channel",
      description:
        "Change an alert channel. config, when given, replaces the plain fields; secrets you leave out are kept, an empty string clears one. The kind cannot change.",
      method: "PATCH",
      path: "alerts/channels/:id",
      input: S.Struct({ id: Id, ...channelFields }),
      run: ({ id, ...rest }) =>
        guard(async () => ({ channel: await alerts.updateChannel(toId(id), draftOf(rest)) })),
    }),
    action({
      name: "delete_alert_channel",
      description:
        "Delete an alert channel, and drop it from the default channels and every bot's list.",
      method: "DELETE",
      path: "alerts/channels/:id",
      input: S.Struct({ id: Id }),
      run: ({ id }) =>
        guard(async () => {
          await alerts.deleteChannel(toId(id))
          return { ok: true }
        }),
    }),
    action({
      name: "test_alert_channel",
      description:
        "Send a test alert through a saved channel now and say whether it went (a heartbeat's test is one ping). The error never contains a secret.",
      method: "POST",
      path: "alerts/channels/:id/test",
      input: S.Struct({ id: Id }),
      run: ({ id }) => guard(() => alerts.testChannel(toId(id))),
    }),
    action({
      name: "test_alert_draft",
      description:
        "Send a test through a channel that is not saved, as the Settings form has it; with id, the saved channel's secrets fill what the draft leaves out. Nothing is saved.",
      method: "POST",
      path: "alerts/channels/test",
      input: S.Struct({ id: optional(Id), kind: optional(S.String), ...channelFields }),
      run: ({ id, ...rest }) =>
        guard(() => alerts.testChannel(id === undefined ? undefined : toId(id), draftOf(rest))),
    }),
    action({
      name: "set_bot_alerts",
      description:
        'A bot\'s own alert settings, the whole of them: mode "inherit" (the default channels), "off" (none; its heartbeat still tells the truth) or "custom" (channels instead), threshold overrides in seconds, and health_checks ([{name, url, json_field?}]: an HTTP GET that must answer 2xx, and with json_field that top-level field true). Empty: inherit everything.',
      method: "PUT",
      path: "bots/:name/alerts",
      input: S.Struct({
        name: S.String,
        mode: optional(S.Literals(["inherit", "off", "custom"])),
        channels: optional(S.Array(S.Number)),
        down_after: optional(S.Number),
        up_after: optional(S.Number),
        remind_every: optional(S.Number),
        handle_within: optional(S.Number),
        health_checks: optional(S.Array(HealthCheck)),
      }),
      run: ({ name, ...rest }) =>
        guard(async () => ({
          alerts: await alerts.setBotAlerts(name, {
            ...rest,
            ...(rest.channels ? { channels: [...rest.channels] } : {}),
            ...(rest.health_checks
              ? { health_checks: rest.health_checks.map((c) => ({ ...c })) }
              : {}),
          } as BotAlerts),
        })),
    }),
    action({
      name: "hold_bot",
      description:
        "Hold a bot down on purpose: while held, throne does not bring it back and its being gone alerts nobody (its heartbeat monitor is paused), but a bot that is up and not hearing its channel still alerts. Not a stop: a running bot keeps running. Lasts for minutes, until a time, or until release_bot.",
      method: "POST",
      path: "bots/:name/hold",
      input: S.Struct({
        name: S.String,
        minutes: optional(S.Number),
        until: optional(S.String.annotate({ description: "an RFC 3339 time" })),
        reason: optional(S.String),
      }),
      run: ({ name, ...rest }) =>
        guard(async () => ({ ok: true, hold: await alerts.hold(name, rest) })),
    }),
    action({
      name: "release_bot",
      description:
        "End a bot's hold (hold_bot): throne keeps it running and its alerts apply again from the next check.",
      method: "DELETE",
      path: "bots/:name/hold",
      input: S.Struct({ name: S.String }),
      run: ({ name }) => guard(async () => ({ ok: true, hold: await alerts.release(name) })),
    }),
    action({
      name: "dismiss_bot_alert",
      description:
        "Dismiss a bot's current outage from the Inbox and the person's devices. Its alerts to channels, its heartbeat and throne keeping it running are unchanged; the next outage shows again. dismissed: false when it is not alerted down.",
      method: "POST",
      path: "bots/:name/dismiss",
      input: S.Struct({ name: S.String }),
      run: ({ name }) => guard(async () => ({ ok: true, ...(await alerts.dismiss(name)) })),
    }),
  ]
}
