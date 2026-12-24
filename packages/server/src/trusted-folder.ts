import { trustedLabel } from "@throne/protocol"

type Call = <T>(method: string, params: Record<string, unknown>) => Promise<T>

/**
 * A launch's params with the folder throne vouches for resolved, as the
 * terminal will report its cwd: through a symlink (~/.throne) the two would
 * never match and the trust dialog would wait for the person. Resolved on the
 * machine that runs it; left as written when that cannot be asked.
 */
export async function resolveTrusted(
  call: Call,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const labels = params.labels as Record<string, string> | undefined
  const folder = labels?.[trustedLabel]
  if (!folder) return params
  const ran = await call<{ code: number | null; stdout?: string }>("machine.exec", {
    argv: ["sh", "-c", 'cd -- "$1" && pwd -P', "sh", folder],
    timeout: 20,
    ...(params.on ? { on: params.on } : {}),
  }).catch(() => undefined)
  if (ran?.code !== 0) return params
  const resolved = Buffer.from(ran.stdout ?? "", "base64")
    .toString("utf8")
    .replace(/\n$/, "")
  return resolved ? { ...params, labels: { ...labels, [trustedLabel]: resolved } } : params
}
