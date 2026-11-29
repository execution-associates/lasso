import { describe, expect, it } from "vitest"
import { parseDiff, statusMark } from "./diff.ts"

const diff = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1,3 +1,3 @@ export const a
 keep
-old
+new
\\ No newline at end of file
diff --git a/gone.txt b/gone.txt
deleted file mode 100644
index 3333333..0000000
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
---- a line that starts with dashes
diff --git a/logo.png b/logo.png
index 4444444..5555555 100644
Binary files a/logo.png and b/logo.png differ
`

describe("parseDiff", () => {
  it("splits a diff into files and tells its lines apart", () => {
    const files = parseDiff(diff)
    expect(files.map((file) => file.path)).toEqual(["src/a.ts", "gone.txt", "logo.png"])
    expect(files[0]?.lines).toEqual([
      { kind: "hunk", text: "@@ -1,3 +1,3 @@ export const a" },
      { kind: "context", text: "keep" },
      { kind: "removed", text: "old" },
      { kind: "added", text: "new" },
      { kind: "note", text: "No newline at end of file" },
    ])
  })

  it("a removed line that looks like a file header is still a removed line", () => {
    expect(parseDiff(diff)[1]?.lines.at(-1)).toEqual({
      kind: "removed",
      text: "--- a line that starts with dashes",
    })
  })

  it("a binary file is one note", () => {
    expect(parseDiff(diff)[2]?.lines).toEqual([{ kind: "note", text: "Binary file" }])
  })

  it("nothing in, nothing out", () => {
    expect(parseDiff("")).toEqual([])
  })

  it("each status has its mark", () => {
    expect(statusMark("untracked")).toBe("?")
    expect(statusMark("renamed")).toBe("R")
  })
})
