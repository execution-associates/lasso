import { Parked, projectLabel } from "@lasso/protocol"
import { groupName } from "./fleet.ts"

export { Parked }

/** The project a parked agent belongs to, named as a live terminal's group is. */
export const projectOfParked = (parked: Parked): string =>
  groupName(parked.machine, parked.labels[projectLabel], parked.cwd)

/** How long ago something happened, in a few words. */
export const ago = (nowMs: number, thenMs: number): string => {
  const minutes = Math.floor((nowMs - thenMs) / 60_000)
  if (minutes < 1) return "just now"
  if (minutes < 60) return `${minutes} min ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours} h ago`
  const days = Math.floor(hours / 24)
  return `${days} d ago`
}

/** What a round of parking came to, in one line. */
export const parkedNotice = (parked: number, refused: number, reason: string | null): string => {
  const done =
    parked === 0 ? "Marked nothing done." : `Marked ${parked} agent${parked === 1 ? "" : "s"} done.`
  return refused === 0
    ? done
    : `${done} ${refused} could not be marked done${reason === null ? "." : `: ${reason}`}`
}
