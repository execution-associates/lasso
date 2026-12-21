#!/usr/bin/env -S uv run --quiet --script
# /// script
# requires-python = ">=3.11"
# dependencies = ["pyjwt[crypto]", "httpx"]
# ///
"""Read-only App Store Connect checks for the iPhone app's release (infra/src/release/ios.ts).

Credentials come from the environment only (ios.ts fills them with
`op run`): ASC_KEY_ID, ASC_ISSUER_ID, ASC_KEY_P8. Nothing here prints the key
or the token, and every request is a GET.

  asc.py apps                      list apps (does the key authenticate?)
  asc.py bundle-ids                read bundle IDs
  asc.py certificates              read certificates
  asc.py bundle-id BUNDLE_ID       is this bundle id registered?
  asc.py app BUNDLE_ID             is there an app record for this bundle id?
  asc.py builds BUNDLE_ID          recent builds of that app and their processing state
  asc.py groups BUNDLE_ID          its TestFlight groups, and whether the newest build is in each
  asc.py version BUNDLE_ID VERSION the newest processed (VALID) build of that marketing version

Prints one line: "OK <detail>" or "FAIL <kind> <detail>". Exit status: 0 ok,
10 key rejected or not set, 11 Program License Agreement not accepted,
12 other HTTP error, 13 network error, 20 (app, builds, version) no app record,
22 (version only) no processed build of that version.
"""

import os
import sys
import time

import httpx
import jwt

BASE = "https://api.appstoreconnect.apple.com"


def token() -> str:
    try:
        kid, iss = os.environ["ASC_KEY_ID"], os.environ["ASC_ISSUER_ID"]
        pem = os.environ["ASC_KEY_P8"]
    except KeyError as e:
        done(10, "FAIL credentials", f"{e.args[0]} is not set")
    if "\\n" in pem and "\n" not in pem.strip():
        pem = pem.replace("\\n", "\n")
    now = int(time.time())
    try:
        return jwt.encode(
            {"iss": iss, "iat": now, "exp": now + 600, "aud": "appstoreconnect-v1"},
            pem,
            algorithm="ES256",
            headers={"kid": kid, "typ": "JWT"},
        )
    except Exception as e:  # a malformed key; never echo it
        done(10, "FAIL credentials", f"the private key is not a usable ES256 key ({type(e).__name__})")


def done(code: int, head: str, detail: str = "") -> None:
    print(f"{head} {detail}".strip())
    sys.exit(code)


def get(path: str, params: dict | None = None) -> dict:
    try:
        r = httpx.get(
            BASE + path,
            params=params,
            headers={"Authorization": f"Bearer {token()}"},
            timeout=30,
        )
    except httpx.HTTPError as e:
        done(13, "FAIL network", f"{type(e).__name__}: {e}")
    if r.status_code < 300:
        return r.json()
    errors = []
    try:
        errors = r.json().get("errors", [])
    except ValueError:
        pass
    text = " ".join(f"{e.get('code', '')} {e.get('detail', e.get('title', ''))}" for e in errors) or r.text[:200]
    if r.status_code == 401:
        done(10, "FAIL auth", f"HTTP 401: {text}")
    if r.status_code == 403 and ("agreement" in text.lower() or "REQUIRED_AGREEMENTS" in text):
        done(11, "FAIL agreement", f"HTTP 403: {text}")
    done(12, "FAIL http", f"HTTP {r.status_code}: {text}")


def main() -> None:
    cmd = sys.argv[1] if len(sys.argv) > 1 else ""
    arg = sys.argv[2] if len(sys.argv) > 2 else ""
    if cmd == "apps":
        d = get("/v1/apps", {"limit": 50, "fields[apps]": "name,bundleId"})
        names = ", ".join(a["attributes"]["bundleId"] for a in d["data"]) or "none"
        done(0, "OK", f"{len(d['data'])} app(s): {names}")
    elif cmd == "bundle-ids":
        get("/v1/bundleIds", {"limit": 1})
        done(0, "OK", "bundle IDs readable")
    elif cmd == "certificates":
        get("/v1/certificates", {"limit": 1})
        done(0, "OK", "certificates readable")
    elif cmd == "bundle-id" and arg:
        d = get("/v1/bundleIds", {"filter[identifier]": arg, "fields[bundleIds]": "identifier,name,platform"})
        hit = [b for b in d["data"] if b["attributes"]["identifier"] == arg]
        if not hit:
            done(21, "FAIL no-bundle-id", f"{arg} is not registered")
        done(0, "OK", f"{hit[0]['attributes']['identifier']} registered ({hit[0]['attributes'].get('name')})")
    elif cmd == "groups" and arg:
        d = get("/v1/apps", {"filter[bundleId]": arg})
        if not d["data"]:
            done(20, "FAIL no-app", f"no app record for {arg}")
        app_id = d["data"][0]["id"]
        newest = get("/v1/builds", {"filter[app]": app_id, "sort": "-uploadedDate", "limit": 1})["data"]
        groups = get(f"/v1/apps/{app_id}/betaGroups", {"limit": 50})["data"]
        rows = []
        for g in groups:
            a = g["attributes"]
            has = ""
            if newest:
                ids = {b["id"] for b in get(f"/v1/betaGroups/{g['id']}/builds", {"limit": 200})["data"]}
                has = ", newest build in it" if newest[0]["id"] in ids else ", newest build NOT in it"
            testers = len(get(f"/v1/betaGroups/{g['id']}/betaTesters", {"limit": 200})["data"])
            rows.append(
                f"{a.get('name')} ({'internal' if a.get('isInternalGroup') else 'external'}"
                f"{', automatic' if a.get('hasAccessToAllBuilds') else ''}, {testers} tester(s){has})"
            )
        done(0, "OK", "; ".join(rows) or "no TestFlight groups")
    elif cmd == "version" and arg and len(sys.argv) > 3:
        version = sys.argv[3]
        d = get("/v1/apps", {"filter[bundleId]": arg})
        if not d["data"]:
            done(20, "FAIL no-app", f"no app record for {arg}")
        b = get(
            "/v1/builds",
            {
                "filter[app]": d["data"][0]["id"],
                "filter[preReleaseVersion.version]": version,
                "filter[processingState]": "VALID",
                "sort": "-uploadedDate",
                "limit": 1,
                "fields[builds]": "version,processingState",
            },
        )["data"]
        if not b:
            done(22, "FAIL no-build", f"no processed build of {version}")
        done(0, "OK", f"{b[0]['attributes']['version']} VALID")
    elif cmd in ("app", "builds") and arg:
        d = get("/v1/apps", {"filter[bundleId]": arg, "fields[apps]": "name,bundleId,sku"})
        if not d["data"]:
            done(20, "FAIL no-app", f"no app record for {arg}")
        app = d["data"][0]
        if cmd == "app":
            a = app["attributes"]
            done(0, "OK", f"{a.get('name')} (sku {a.get('sku')}, id {app['id']})")
        b = get(
            "/v1/builds",
            {
                "filter[app]": app["id"],
                "sort": "-uploadedDate",
                "limit": 5,
                "fields[builds]": "version,processingState,uploadedDate,expired",
            },
        )
        rows = [
            f"{x['attributes']['version']} {x['attributes']['processingState']}"
            f"{' (expired)' if x['attributes'].get('expired') else ''} uploaded {x['attributes'].get('uploadedDate')}"
            for x in b["data"]
        ]
        done(0, "OK", "; ".join(rows) or "no builds yet")
    else:
        print(__doc__)
        sys.exit(2)


if __name__ == "__main__":
    main()
