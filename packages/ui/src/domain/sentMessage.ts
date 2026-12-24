// A message throne put into an agent's prompt for someone else (send_agent):
// "Message from Jessica:" over the words, and, when an answer is wanted,
// throne's footer telling the agent how to reply. The header and the footer
// are throne's bookkeeping: the chat shows who it is from and that a reply
// is wanted, and the words alone. Kept in step with the server's
// `replyFooter` (replies.ts) and send_agent's header (api.ts).

export interface SentMessage {
  /** Who sent it, as the header names them; empty when it names no one. */
  readonly from: string
  /** The message itself. */
  readonly text: string
  /** It carries throne's reply footer: an answer is wanted. */
  readonly wantsReply: boolean
}

const header = /^Message from ([^\n]+?):\n/
const footer = /\n*---\nthrone: to answer this message,[\s\S]*$/

/** The message throne sent, or undefined when the text is not one. */
export const sentMessage = (text: string): SentMessage | undefined => {
  const named = header.exec(text)
  const wantsReply = footer.test(text)
  if (!named && !wantsReply) return undefined
  const body = (named ? text.slice(named[0].length) : text).replace(footer, "").trim()
  return { from: named?.[1]?.trim() ?? "", text: body, wantsReply }
}
