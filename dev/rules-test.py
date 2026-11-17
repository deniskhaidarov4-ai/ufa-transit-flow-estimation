#!/usr/bin/env python3
"""dev/rules-test.py — exercise the DEV project's Firestore rules as behaviour.

Creates three throwaway accounts in the dev project (owner / editor / outsider)
via the public web API key, then drives Firestore over REST and checks each rule
outcome. Read-only with respect to application code; it only writes documents it
creates itself, all prefixed `rules-test-`.

    export UFA_TEST_PASSWORD='<the test accounts' password>'
    python dev/rules-test.py

Exit code 0 = every expectation met.

The password is supplied by environment variable rather than stored here: this
file is published in a public Space repository, and a hardcoded password would
hand out a working login to the dev project. Anyone signed in there can read
every dev workspace, because `allow read` on /workspaces is (deliberately) open
to all signed-in users.

Why REST and not the UI: this tests the rules directly, without a browser
session, and can assert exact status codes (200 allowed, 403 denied).

Known blind spot, found 2026-02-11: these checks prove a NON-admin is refused,
but nothing here proves the ADMIN is allowed. A ruleset that locked out every
account would still pass. After publishing rules, the admin must attempt one
real write (save global mirrors in the app).
"""

import json
import os
import sys
import urllib.error
import urllib.request

API_KEY = "AIzaSyA8Z5pf1rR0XY-6khQiM2X5FTGfYD6wSVQ"  # public by design; identifies, never authorises
PROJECT = "ufa-transit-estimator-dev"
DOCS = f"https://firestore.googleapis.com/v1/projects/{PROJECT}/databases/(default)/documents"
IDENTITY = "https://identitytoolkit.googleapis.com/v1/accounts"

PASSWORD = os.environ.get("UFA_TEST_PASSWORD")
if not PASSWORD:
    sys.exit(
        "UFA_TEST_PASSWORD is not set.\n"
        "The three rules-test accounts' password is deliberately not stored in this\n"
        "file because it is published in a public repository. Set it first:\n"
        "    export UFA_TEST_PASSWORD='...'"
    )

OWNER_EMAIL = "rules-test-owner@example.com"
EDITOR_EMAIL = "rules-test-editor@example.com"
OUTSIDER_EMAIL = "rules-test-outsider@example.com"


def call(url, method="GET", body=None, token=None):
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(url, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if token:
        req.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, resp.read().decode()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode()
    except urllib.error.URLError as exc:
        return 0, str(exc)


def account(email):
    """Sign up, or sign in if the account already exists from a previous run."""
    payload = {"email": email, "password": PASSWORD, "returnSecureToken": True}
    status, body = call(f"{IDENTITY}:signUp?key={API_KEY}", "POST", payload)
    if status != 200:
        status, body = call(f"{IDENTITY}:signInWithPassword?key={API_KEY}", "POST", payload)
    if status != 200:
        print(f"  ! could not authenticate {email}: {status} {body[:160]}")
        return None, None
    parsed = json.loads(body)
    return parsed["idToken"], parsed["localId"]


def ws_fields(owner_uid, editor_emails, data="{}"):
    return {
        "fields": {
            "ownerId": {"stringValue": owner_uid},
            "editors": {"arrayValue": {"values": [{"stringValue": e} for e in editor_emails]}},
            "data": {"stringValue": data},
        }
    }


results = []


def check(name, expected, actual):
    ok = actual in expected
    results.append(ok)
    mark = "PASS" if ok else "FAIL"
    want = "/".join(str(e) for e in expected)
    print(f"  [{mark}] {name:<52} expected {want:<8} got {actual}")
    return ok


def main():
    print("Authenticating three throwaway accounts in the dev project…")
    owner_token, owner_uid = account(OWNER_EMAIL)
    editor_token, _ = account(EDITOR_EMAIL)
    outsider_token, outsider_uid = account(OUTSIDER_EMAIL)
    if not all([owner_token, editor_token, outsider_token]):
        print("\nCould not create test accounts. Is Email/Password auth enabled?")
        return 1

    doc_id = "rules-test-workspace"
    url = f"{DOCS}/workspaces/{doc_id}"
    print(f"\nExercising rules against workspaces/{doc_id}\n")

    call(url, "DELETE", token=owner_token)  # clean slate if a previous run left one

    # 1. Owner creates. Rules require ownerId == uid and an empty editors list.
    status, _ = call(f"{DOCS}/workspaces?documentId={doc_id}", "POST",
                     ws_fields(owner_uid, []), owner_token)
    check("owner creates workspace", {200}, status)
    if status != 200:
        print("\n  Cannot continue — is firestore.dev.rules published in the dev project?")
        return 1

    # 2. Owner saves normally.
    status, _ = call(url, "PATCH", ws_fields(owner_uid, [], '{"v":2}'), owner_token)
    check("owner saves", {200}, status)

    # 3. Owner invites the editor by EMAIL (what the app stores).
    status, _ = call(url, "PATCH", ws_fields(owner_uid, [EDITOR_EMAIL], '{"v":3}'), owner_token)
    check("owner invites editor by email", {200}, status)

    # 4. THE FIX: an invited editor can save. Production rules compared uid, so
    #    this was always denied.
    status, _ = call(url, "PATCH", ws_fields(owner_uid, [EDITOR_EMAIL], '{"v":4}'), editor_token)
    check("invited editor saves", {200}, status)

    # 5. Hardening: an editor must not be able to widen access.
    status, _ = call(url, "PATCH",
                     ws_fields(owner_uid, [EDITOR_EMAIL, OUTSIDER_EMAIL], '{"v":5}'), editor_token)
    check("editor cannot change editors list", {403}, status)

    # 6. THE HOLE: an outsider tries to seize the workspace by naming themselves
    #    editor in the INCOMING document. Production rules allowed this.
    seize = ws_fields(outsider_uid, [OUTSIDER_EMAIL], '{"pwned":true}')
    status, _ = call(url, "PATCH", seize, outsider_token)
    check("outsider cannot seize workspace", {403}, status)

    # 7. Outsider cannot write at all.
    status, _ = call(url, "PATCH", ws_fields(owner_uid, [EDITOR_EMAIL], '{"v":7}'), outsider_token)
    check("outsider cannot save", {403}, status)

    # 8. Outsider cannot delete.
    status, _ = call(url, "DELETE", token=outsider_token)
    check("outsider cannot delete", {403}, status)

    # 9. config/global is now matched: 200 (exists) or 404 (absent) both mean
    #    ALLOWED; 403 means the rules never matched it, as in production.
    status, _ = call(f"{DOCS}/config/global", token=owner_token)
    check("signed-in read of config/global allowed", {200, 404}, status)

    # 10. Only the admin email may write config/global.
    status, _ = call(f"{DOCS}/config/global", "PATCH",
                     {"fields": {"overpassMirrors": {"arrayValue": {"values": []}}}}, outsider_token)
    check("non-admin cannot write config/global", {403}, status)

    # 11. Chunked workspaces (2.3.13.1). A chunk carries no permissions of its
    #     own: everything is derived from the PARENT document with get(). These
    #     four checks are what make that rule worth having.
    chunk_url = f"{DOCS}/workspaces/{doc_id}/chunks/0"
    chunk_fields = {"fields": {"seq": {"integerValue": "0"},
                               "part": {"stringValue": "H4sIAAAA"}}}
    status, _ = call(f"{DOCS}/workspaces/{doc_id}/chunks?documentId=0", "POST",
                     chunk_fields, owner_token)
    check("owner writes a chunk", {200}, status)

    status, _ = call(chunk_url, "PATCH", chunk_fields, editor_token)
    check("invited editor writes a chunk", {200}, status)

    status, _ = call(chunk_url, token=outsider_token)
    check("signed-in read of a chunk allowed", {200}, status)

    status, _ = call(chunk_url, "PATCH", chunk_fields, outsider_token)
    check("outsider cannot write a chunk", {403}, status)

    status, _ = call(chunk_url, "DELETE", token=outsider_token)
    check("outsider cannot delete a chunk", {403}, status)

    # 12. Owner deletes their own workspace. Production had no delete rule at all.
    status, _ = call(url, "DELETE", token=owner_token)
    check("owner deletes own workspace", {200}, status)

    # 13. A chunk whose parent is gone is unreadable-by-write: the rules' get()
    #     finds nothing, so nobody can write into an orphaned workspace id.
    status, _ = call(chunk_url, "PATCH", chunk_fields, owner_token)
    check("cannot write a chunk under a deleted workspace", {403}, status)

    passed = sum(results)
    total = len(results)
    print(f"\n{passed}/{total} checks passed.")
    if passed != total:
        print("Investigate the FAIL lines above; they map to the review notes in firestore.dev.rules.")
    return 0 if passed == total else 1


if __name__ == "__main__":
    sys.exit(main())
