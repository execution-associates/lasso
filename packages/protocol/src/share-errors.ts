// Only these messages can cross the sharing routes or be displayed from stored failures.
export const shareErrors = {
  unknown: "Sharing failed. Refresh and try again.",
  local: "Open throne locally to manage Cloudflare accounts and hosts.",
  invalid: "Throne couldn’t read this request. Refresh and try again.",
  cloudflare:
    "Cloudflare refused the request. Check the token and its permissions in Settings › Connections › Cloudflare.",
  permissions:
    "The token lacks permissions. Check permissions in Settings › Connections › Cloudflare and grant the missing ones.",
  dns: "A DNS record already uses this host. Choose another hostname.",
  worker: "Another Worker uses this host. Choose a different subdomain.",
  foreign: "This Worker belongs to another installation. Choose another host.",
  unverified: "Throne could not verify this Worker. Check its ownership before trying again.",
  sender:
    "This host can’t send invitations. Enable Email Sending and check the host in Settings › Connections › Cloudflare.",
  inUse: "Unshare this account’s Pages and Docs before removing it.",
  offline: "Throne didn’t answer. Check your connection and try again.",
  copy: "The link couldn’t be copied. Select it and copy it manually.",
  settings: "Throne couldn’t read these settings. Refresh and try again.",
  changed: "Sharing changed. Review the current settings.",
  email: "Enter an email address.",
  noAccounts: "This token sees no accounts. Grant Account Settings Read.",
  edge: "The sharing Worker refused the request. Check the host in Settings › Connections › Cloudflare and try again.",
  open: "Open the Page first.",
  address: "Address Pages cannot be shared. Open an HTML file or folder.",
  source: "The Page source changed. Unshare it before choosing a different source.",
  other: "This Page belongs to another agent. Open it from that agent’s pane.",
  durable: "Sharing is unavailable. Try again later.",
  zonePrefix: "Use share followed by your zone.",
  revision: "Sharing changed. Reopen the dialog to review it.",
  owner: "Only Pages opened by an agent can be shared. Ask the agent to open this Page.",
  options: "Check the sharing options.",
  person: "Enter a valid email and choose view or edit.",
  host: "Set up a host in Settings › Connections › Cloudflare.",
  subdomain: "Choose a valid subdomain.",
  existing: "Choose an existing host. Set up a subdomain from local throne.",
  move: "Unshare before changing hosts.",
  notShared: "This Page is not shared.",
  deleting: "Unsharing is in progress. Wait for it to finish.",
  limit: "The sharing details are too long. Invite fewer people or choose a smaller folder.",
  stale: "The source, owner or sharing request changed. Ask the agent to share again.",
  refresh: "Sharing changed. Refresh and try again.",
  setup: "Set up this host from local throne.",
  listed: "Choose a listed person.",
  superseded: "A newer sharing request replaced this one. Review the latest request in Inbox.",
  privateFile: "This file looks private. Choose an HTML file.",
  tooMany: "There are too many files to review. Choose a smaller folder.",
  fileCount: "Choose a Page folder with at most 500 files.",
  index: "Use a folder with index.html and at most 500 files.",
  missing: "A Page file is missing. Restore it and try again.",
  size: "Keep each file under 25 MiB and the Page under 100 MiB.",
  fileChanged: "A file changed while publishing. Try again.",
  manifest: "The Worker returned an invalid file list. Update the Worker and try again.",
  accountSetup: "Set up this account locally before publishing.",
  zone: "Choose a subdomain in a zone on this account.",
  taken: "This host already has a Page. Choose a different subdomain.",
  ownership: "The Worker changed during setup. Check its ownership again.",
  readonly: "Infrastructure changes are disabled. Ask the administrator to enable them.",
  inactive: "Replace the inactive Cloudflare token.",
  account: "Choose a Cloudflare account.",
  token: "Add a Cloudflare token.",
  enterToken: "Enter a token.",
  label: "Choose an account and enter a label.",
  doc: "Choose an existing Doc.",
  workerOutdated:
    "The sharing Worker can’t serve Docs and throne couldn’t update it. Select Update Worker in Settings › Connections › Cloudflare, then share again.",
  docsReadOnly:
    "Docs are read-only on this server. Change a Doc’s sharing on the throne that runs your Docs.",
  page: "Choose a Page.",
}
const known = new Set(Object.values(shareErrors))
export function shareErrorText(text: string) {
  if (known.has(text)) return text
  const prefix = "Sharing was not changed. "
  return text.startsWith(prefix) && known.has(text.slice(prefix.length))
    ? text
    : shareErrors.unknown
}
