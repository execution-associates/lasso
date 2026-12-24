import { describe, expect, it } from "vitest"
import { sentMessage } from "./sentMessage.ts"

const footer = [
  "",
  "---",
  "throne: to answer this message, run this in a shell with your reply in place of <your reply> (any number of lines):",
  "mkdir -p ~/.throne-replies && cat >> ~/.throne-replies/Hc4oEotduxyDc8lH7SjyA2SY <<'THRONE_REPLY'",
  "<your reply>",
  "THRONE_REPLY",
  "(or call throne's reply_message tool with token Hc4oEotduxyDc8lH7SjyA2SY). You may answer more than once.",
].join("\n")

describe("sentMessage", () => {
  it("names the sender, keeps the words, and drops throne's reply footer", () => {
    expect(
      sentMessage(`Message from Jessica:\nSTOP: cancel it.\n\nReply "stopped".${footer}`),
    ).toEqual({
      from: "Jessica",
      text: 'STOP: cancel it.\n\nReply "stopped".',
      wantsReply: true,
    })
  })

  it("reads a message with no sender, and one that wants no reply", () => {
    expect(sentMessage(`Check the deploy.${footer}`)).toEqual({
      from: "",
      text: "Check the deploy.",
      wantsReply: true,
    })
    expect(sentMessage("Message from Sam via claude.ai:\nFYI")).toEqual({
      from: "Sam via claude.ai",
      text: "FYI",
      wantsReply: false,
    })
  })

  it("leaves what the person typed alone", () => {
    expect(sentMessage("fix the login --- please")).toBeUndefined()
    expect(sentMessage("Message from me: inline, no newline")).toBeUndefined()
  })
})
