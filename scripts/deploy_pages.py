#!/usr/bin/env python3
"""Zero-approval Cloudflare Pages direct-upload deploy.

Usage: deploy.py <project> [app_dir]
Credential: custom.cloudflare-pages-deploy (Pages Edit token, bearer).
Account token is used only for upload-token + deployment creation;
asset upload uses the short-lived JWT Cloudflare returns.
"""
import base64, json, os, sys, urllib.request, uuid
sys.path.insert(0, "/opt/muse/skills/custom-connector-setup/bin")
sys.path.insert(0, os.path.expanduser("~/workspace/custom-connectors/custom.cloudflare-pages-deploy/bin/pylibs"))
from dynamic_credentials import add_surrogate_to_request, read_json_response
from blake3 import blake3

ACCOUNT = "e70beb0d6ecb9d8c52f63dc75551c7a1"
API = "https://api.cloudflare.com/client/v4"
CONNECTOR = "custom.cloudflare-pages-deploy"
HOSTS = ["api.cloudflare.com"]

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *a):
        raise RuntimeError("redirect refused, verify the endpoint")

OPENER = urllib.request.build_opener(NoRedirect())

def ct(p):
    return {".html":"text/html",".css":"text/css",".js":"application/javascript",
            ".mjs":"application/javascript",".json":"application/json",
            ".webmanifest":"application/manifest+json",".jpg":"image/jpeg",
            ".png":"image/png",".mp4":"video/mp4",".gz":"application/gzip",".md":"text/markdown",".ttf":"font/ttf"
            }.get(os.path.splitext(p)[1], "application/octet-stream")

def account_request(method, path, body=None, content_type="application/json"):
    data = body if isinstance(body, (bytes, type(None))) else json.dumps(body).encode()
    req = urllib.request.Request(API + path, data=data, method=method)
    req.add_header("Content-Type", content_type)
    add_surrogate_to_request(req, CONNECTOR, allowed_hosts=HOSTS)
    with OPENER.open(req, timeout=120) as r:
        return read_json_response(r)

def jwt_request(path, jwt, payload):
    req = urllib.request.Request(API + path, data=json.dumps(payload).encode(), method="POST")
    req.add_header("Authorization", "Bearer " + jwt)
    req.add_header("Content-Type", "application/json")
    with OPENER.open(req, timeout=300) as r:
        return read_json_response(r)

def collect(app):
    files = []
    for root, dirs, fs in os.walk(app):
        dirs[:] = [d for d in dirs if d not in ("screenshots", "tests", "tools")]
        for f in sorted(fs):
            p = os.path.join(root, f)
            rel = "/" + os.path.relpath(p, app)
            if rel == "/kit/vendor/dexie.mjs":
                continue
            if rel in ("/_worker.js", "/_redirects", "/_headers", "/_routes.json"):
                continue
            data = open(p, "rb").read()
            ext = os.path.splitext(f)[1].lstrip(".")
            h = blake3(base64.b64encode(data) + ext.encode()).hexdigest()[:32]
            files.append({"path": rel, "hash": h, "size": len(data),
                          "b64": base64.b64encode(data).decode()})
    return files

def main():
    project = sys.argv[1]
    app = sys.argv[2] if len(sys.argv) > 2 else os.path.expanduser("~/workspace/love-diary/app")
    files = collect(app)
    manifest = {f["path"]: f["hash"] for f in files}
    print(len(files), "files", flush=True)
    for f in files:
        print(f["size"], f["path"], f["hash"], flush=True)

    try:
        created = account_request("POST", f"/accounts/{ACCOUNT}/pages/projects", {"name": project, "production_branch": "main"})
        print("project create", json.dumps(created)[:500], flush=True)
    except Exception as e:
        print("project create skipped/failed (may exist):", e, flush=True)
    tok = account_request("GET", f"/accounts/{ACCOUNT}/pages/projects/{project}/upload-token")
    if not tok.get("success"):
        print("upload-token failed", json.dumps(tok)[:1000]); return 1
    jwt = tok["result"]["jwt"]
    print("upload token ok", flush=True)

    # Only upload assets Cloudflare does not already have (videos are big).
    chk0 = jwt_request("/pages/assets/check-missing", jwt, {"hashes": list(manifest.values())})
    missing0 = set(chk0.get("result") or []) if chk0.get("success") else set(manifest.values())
    to_upload = [f for f in files if f["hash"] in missing0]
    print(f"{len(to_upload)} assets to upload, {len(files)-len(to_upload)} already present", flush=True)
    # upload in ~4MB b64 chunks
    chunks, cur, size = [], [], 0
    for f in to_upload:
        if size + len(f["b64"]) > 4_000_000 and cur:
            chunks.append(cur); cur, size = [], 0
        cur.append(f); size += len(f["b64"])
    if cur:
        chunks.append(cur)
    for i, ch in enumerate(chunks):
        assets = [{"key": f["hash"], "value": f["b64"],
                   "metadata": {"contentType": ct(f["path"])}, "base64": True} for f in ch]
        res = jwt_request("/pages/assets/upload", jwt, assets)
        if not res.get("success"):
            print("upload failed", i, json.dumps(res)[:1000]); return 1
        print(f"uploaded chunk {i+1}/{len(chunks)} ({len(ch)} assets)", flush=True)

    hashes = list(manifest.values())
    ups = jwt_request("/pages/assets/upsert-hashes", jwt, {"hashes": hashes})
    if not ups.get("success"):
        print("upsert failed", json.dumps(ups)[:1000]); return 1
    chk = jwt_request("/pages/assets/check-missing", jwt, {"hashes": hashes})
    missing = (chk.get("result") or []) if chk.get("success") else ["check-failed"]
    if missing:
        print("missing assets", missing); return 1
    print("all hashes present", flush=True)

    boundary = "----912" + uuid.uuid4().hex
    chunks = []
    for name, value in (("manifest", json.dumps(manifest)), ("branch", "main")):
        chunks.append(f"--{boundary}\r\nContent-Disposition: form-data; name=\"{name}\"\r\n\r\n{value}\r\n".encode())
    worker_path = os.path.join(app, "_worker.js")
    if os.path.exists(worker_path):
        # Advanced mode: _worker.bundle is multipart inside multipart.
        inner = "----worker" + uuid.uuid4().hex
        metadata = json.dumps({"main_module": "_worker.js"})
        bundle = (
            f"--{inner}\r\nContent-Disposition: form-data; name=\"metadata\"\r\n"
            f"Content-Type: application/json\r\n\r\n{metadata}\r\n"
            f"--{inner}\r\nContent-Disposition: form-data; name=\"_worker.js\"; filename=\"_worker.js\"\r\n"
            f"Content-Type: application/javascript+module\r\n\r\n"
        ).encode() + open(worker_path, "rb").read() + f"\r\n--{inner}--\r\n".encode()
        chunks.append(
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"_worker.bundle\"; filename=\"_worker.bundle\"\r\n"
            f"Content-Type: multipart/form-data; boundary={inner}\r\n\r\n".encode()
            + bundle + b"\r\n")
        print("worker bundle attached", len(bundle), "bytes", flush=True)
    chunks.append(f"--{boundary}--\r\n".encode())
    body = b"".join(chunks)
    dep = account_request("POST", f"/accounts/{ACCOUNT}/pages/projects/{project}/deployments",
                          body=body, content_type=f"multipart/form-data; boundary={boundary}")
    if not dep.get("success"):
        print("deployment failed", json.dumps(dep)[:1500]); return 1
    r = dep["result"]
    print(json.dumps({"project": project, "deployment_id": r["id"], "url": r.get("url"),
                      "stage": (r.get("latest_stage") or {}).get("name"),
                      "stage_status": (r.get("latest_stage") or {}).get("status")}))
    return 0

if __name__ == "__main__":
    sys.exit(main())
