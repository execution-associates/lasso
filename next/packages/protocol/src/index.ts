// The wire types lasso's server and UI share.
import { Schema } from "effect"

/** What a program reported about itself through OSC 7501. */
export const TerminalStatus = Schema.Struct({
  state: Schema.String,
  kind: Schema.NullOr(Schema.String),
  msg: Schema.NullOr(Schema.String),
})
export type TerminalStatus = typeof TerminalStatus.Type

export const Terminal = Schema.Struct({
  /** `t7`, or `machine/t7` for a terminal on another machine. */
  address: Schema.String,
  name: Schema.NullOr(Schema.String),
  title: Schema.String,
  cwd: Schema.NullOr(Schema.String),
  /** The foreground program's name: `claude`, `bash`. */
  program: Schema.NullOr(Schema.String),
  live: Schema.Boolean,
  status: Schema.NullOr(TerminalStatus),
  labels: Schema.Record(Schema.String, Schema.String),
  cols: Schema.Number,
  rows: Schema.Number,
  createdMs: Schema.Number,
})
export type Terminal = typeof Terminal.Type

export const Fleet = Schema.Struct({
  /** This machine's herdr-core name. */
  core: Schema.String,
  connected: Schema.Boolean,
  terminals: Schema.Array(Terminal),
})
export type Fleet = typeof Fleet.Type

/** Text frames on a terminal websocket, viewer to server. */
export type TerminalControl =
  | { readonly type: "resize"; readonly cols: number; readonly rows: number }
  | { readonly type: "focus"; readonly focused: boolean }

/** Text frames on a terminal websocket, server to viewer. */
export type TerminalNotice = {
  readonly type: "closed"
  readonly reason: string
}
