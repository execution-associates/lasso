// The messages throne's own tools send, kept in the log once they were sent.
// One table over the actions, so neither a tool nor its caller knows of it;
// send_agent keeps its own as it sends, before it waits for the answer (api.ts).
// Bots' chats and what channels push are kept where chat stores them.
import { type Fleet, terminalKind } from "@throne/protocol"
import type { ThroneAction } from "../actions.ts"
import { gatewayContext } from "../gateway/http.ts"
import type { EventLog, NewEntry } from "./log.ts"

type Sent = Pick<NewEntry, "source" | "to" | "text"> & { by?: string | undefined }
type Values = Readonly<Record<string, unknown>>
const string = (value: unknown) => (typeof value === "string" ? value : "")

/** What an action sent, from its arguments and its answer; undefined when nothing. */
const sent: Readonly<
  Record<string, (args: Values, answer: Values, fleet: Fleet) => Sent | undefined>
> = {
  create_agent: (args, answer) =>
    string(args.prompt) === ""
      ? undefined
      : {
          source: "agents",
          to: `agent:${string(answer.address) || string(answer.agent)}`,
          text: string(args.prompt),
        },
  // A shell is typed commands, and passwords, into: only what goes to an agent is a message.
  send_terminal: (args, _answer, fleet) => toAgent(args, fleet),
  queue_message: (args, _answer, fleet) => toAgent(args, fleet),
  send_to_duet: (args, answer) => ({
    source: "duet",
    to: `duet:${string(answer.channel)}`,
    text: string(args.message),
    by: string(answer.from) || undefined,
  }),
  send_to_claude_project: (args, answer) => ({
    source: "project",
    to: `project:${string(answer.project)}`,
    text: string(args.message),
    by: string(answer.from) || undefined,
  }),
}

function toAgent(args: Values, fleet: Fleet): Sent | undefined {
  const address = string(args.address)
  const terminal = fleet.terminals.find((one) => one.address === address)
  return terminal && terminalKind(terminal) === "agent"
    ? { source: "agents", to: `agent:${address}`, text: string(args.text) }
    : undefined
}

export function logSends(
  actions: ReadonlyArray<ThroneAction>,
  log: Pick<EventLog, "later" | "who">,
  fleet: () => Fleet,
): ReadonlyArray<ThroneAction> {
  return actions.map((one) => {
    const read = sent[one.name]
    if (!read) return one
    const run = one.run as (args: Values) => unknown
    return {
      ...one,
      run: async (args: Values) => {
        const answer = await run(args)
        try {
          const found = read(args, (answer ?? {}) as Values, fleet())
          if (found) {
            const caller = log.who(gatewayContext.getStore())
            log.later({
              kind: "message",
              source: found.source,
              from: caller,
              to: found.to,
              text: found.text,
              ...(found.by === undefined ? {} : { data: { from: found.by } }),
            })
          }
        } catch (error) {
          console.log(`log: ${one.name} was not kept: ${error}`)
        }
        return answer
      },
    } as ThroneAction
  })
}
