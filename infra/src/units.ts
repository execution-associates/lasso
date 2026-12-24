// throne's systemd units, rendered from deploy/host/*.service.in for the
// account throne runs as and where it is installed.
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { account, installDir } from "./settings.ts"
import { inPlaceOfFormer } from "./former-name.ts"

/** `units` is the folder of templates infra/src/stage.ts exported from git, not the checkout's. */
export const unit = (units: string, name: "throne" | "throne-tap" | "throne-llm"): string =>
  inPlaceOfFormer(
    name,
    readFileSync(join(units, `${name}.service.in`), "utf8"),
    "@HOME@",
    `${installDir}/throne`,
  )
    .replaceAll("@HOME@/.local/share/throne/", `${installDir}/`)
    .replaceAll("@USER@", account.user)
    .replaceAll("@HOME@", account.home)
    .replaceAll("@UID@", String(account.uid))
