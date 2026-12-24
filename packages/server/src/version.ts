// throne's version: the repository's package.json, read at build time, so the
// compiled binary carries the version its release was tagged with (the release
// workflow refuses a tag that differs from it).
import pkg from "../../../package.json" with { type: "json" }

export const throneVersion: string = pkg.version
