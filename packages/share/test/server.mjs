// The Bun server suite supplies the uploaded module and test key on stdin.
import { createInterface } from "node:readline"
import { local } from "./local.mjs"
let stop, server
for await (const line of createInterface({ input: process.stdin })) {
  if (!server) {
    server = await local(
      {
        after: (fn) => {
          stop = fn
        },
      },
      JSON.parse(line),
    )
    console.log(server.origin)
  } else console.log(JSON.stringify(server.mail))
}
await stop?.()
