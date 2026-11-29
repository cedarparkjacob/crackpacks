/**
 * Crackpacks private Backblaze B2 gateway.
 *
 * Cloudflare Worker bindings/secrets:
 *   B2_KEY_ID          - bucket-restricted Backblaze application key ID
 *   B2_APPLICATION_KEY - matching application key secret
 *   B2_BUCKET_NAME     - crackpacks
 *   ADMIN_TOKEN        - long random token for upload/delete operations
 *
 * Routes:
 *   GET    /api/list?prefix=...
 *   POST   /api/upload  (multipart field "file", optional "path")
 *   DELETE /api/delete?name=...
 *   GET    /file/<object-name>
 */
const ALLOWED_ORIGINS = new Set(["https://crackpacks.org", "https://www.crackpacks.org"]);
const JSON_HEADERS = { "Content-Type": "application/json; charset=utf-8" };

function cors(request) {
  const origin = request.headers.get("Origin") || "";
  const headers = {
    "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type,Authorization",
    "Access-Control-Max-Age": "86400",
    "Vary": "Origin"
  };
  if (ALLOWED_ORIGINS.has(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return headers;
}
function json(request, data, status = 200, extra = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { ...cors(request), ...JSON_HEADERS, ...extra }
  });
}
function cleanName(value) {
  const name = String(value || "").replace(/^\/+/, "");
  if (!name || name.length > 900 || name.includes("\\") ||
      name.split("/").some(part => !part || part === "." || part === "..")) {
    throw new Error("Invalid object name.");
  }
  return name;
}
function b64(value) {
  return btoa(unescape(encodeURIComponent(value)));
}
async function authorize(env) {
  if (!env.B2_KEY_ID || !env.B2_APPLICATION_KEY || !env.B2_BUCKET_NAME) {
    throw new Error("Backblaze Worker secrets are not configured.");
  }
  const basic = b64(env.B2_KEY_ID + ":" + env.B2_APPLICATION_KEY);
  const response = await fetch("https://api.backblazeb2.com/b2api/v4/b2_authorize_account", {
    headers: { Authorization: "Basic " + basic }
  });
  if (!response.ok) throw new Error("Backblaze authorization failed (" + response.status + ").");
  const auth = await response.json();
  const storage = auth.apiInfo && auth.apiInfo.storageApi;
  const apiUrl = storage && storage.apiUrl;
  const downloadUrl = storage && storage.downloadUrl;
  if (!apiUrl || !downloadUrl) throw new Error("Backblaze authorization response did not include storage API URLs.");
  const allowedBuckets = storage.allowed && storage.allowed.buckets || [];
  let bucketId = allowedBuckets.find(b => b.name === env.B2_BUCKET_NAME)?.id;
  // Bucket-restricted keys may return the permitted bucket ID with a null name.
  // If exactly one bucket is allowed, that ID is unambiguous.
  if (!bucketId && allowedBuckets.length === 1) bucketId = allowedBuckets[0].id;
  if (!bucketId) {
    const listed = await fetch(apiUrl + "/b2api/v4/b2_list_buckets", {
      method: "POST",
      headers: { Authorization: auth.authorizationToken, "Content-Type": "application/json" },
      body: JSON.stringify({ accountId: auth.accountId, bucketName: env.B2_BUCKET_NAME })
    });
    if (!listed.ok) throw new Error("Could not locate the Crackpacks bucket (" + listed.status + ").");
    const data = await listed.json();
    bucketId = (data.buckets || []).find(b => b.bucketName === env.B2_BUCKET_NAME)?.bucketId;
  }
  if (!bucketId) throw new Error("The configured Backblaze bucket was not found.");
  return { ...auth, apiUrl, downloadUrl, bucketId };
}
function requireAdmin(request, env) {
  const supplied = request.headers.get("Authorization") || "";
  if (!env.ADMIN_TOKEN || supplied !== "Bearer " + env.ADMIN_TOKEN) {
    return false;
  }
  return true;
}
async function listFiles(auth, prefix) {
  const response = await fetch(auth.apiUrl + "/b2api/v4/b2_list_file_names", {
    method: "POST",
    headers: { Authorization: auth.authorizationToken, "Content-Type": "application/json" },
    body: JSON.stringify({ bucketId: auth.bucketId, prefix, maxFileCount: 1000 })
  });
  if (!response.ok) throw new Error("Backblaze file listing failed (" + response.status + ").");
  return response.json();
}
async function handle(request, env) {
  const url = new URL(request.url);
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: cors(request) });
  if (request.method === "GET" && url.pathname === "/health") {
    return json(request, { ok: true, service: "crackpacks-b2" });
  }
  const auth = await authorize(env);

  if (request.method === "POST" && url.pathname === "/api/import-bulbagarden") {
    if (!requireAdmin(request, env)) return json(request, { error: "Unauthorized." }, 401);
    const start = Math.max(0, Number.parseInt(url.searchParams.get("start") || "0", 10) || 0);
    const count = Math.min(3, Math.max(1, Number.parseInt(url.searchParams.get("count") || "3", 10) || 3));
    const category = "Category:Pokémon TCG Pocket packs";
    const api = new URL("https://archives.bulbagarden.net/w/api.php");
    api.search = new URLSearchParams({
      action: "query", list: "categorymembers", cmtitle: category,
      cmtype: "file", cmlimit: "500", format: "json"
    }).toString();
    const listing = await fetch(api.toString(), { headers: { "User-Agent": "CrackpacksMediaImporter/1.0 (https://crackpacks.org)" } });
    if (!listing.ok) throw new Error("Could not read the Bulbagarden category (" + listing.status + ").");
    const listingData = await listing.json();
    const members = listingData.query && listingData.query.categorymembers || [];
    const batch = members.slice(start, start + count);
    const existing = await listFiles(auth, "pack-art/");
    const known = new Set((existing.files || []).map(file => file.fileName));
    const results = [];
    for (const member of batch) {
      const original = member.title.replace(/^File:/, "");
      const objectName = cleanName("pack-art/" + original);
      if (known.has(objectName)) {
        results.push({ name: original, status: "already-exists" });
        continue;
      }
      const source = "https://archives.bulbagarden.net/wiki/Special:FilePath/" + encodeURIComponent(original);
      const imageResponse = await fetch(source, { redirect: "follow", headers: { "User-Agent": "CrackpacksMediaImporter/1.0 (https://crackpacks.org)" } });
      if (!imageResponse.ok || !imageResponse.url.startsWith("https://archives.bulbagarden.net/")) {
        results.push({ name: original, status: "download-failed", code: imageResponse.status });
        continue;
      }
      const type = (imageResponse.headers.get("Content-Type") || "").split(";")[0].toLowerCase();
      if (!["image/png", "image/jpeg", "image/webp", "image/gif"].includes(type)) {
        results.push({ name: original, status: "unsupported-type", type });
        continue;
      }
      const bytes = await imageResponse.arrayBuffer();
      if (bytes.byteLength > 8 * 1024 * 1024) {
        results.push({ name: original, status: "too-large", size: bytes.byteLength });
        continue;
      }
      const info = await fetch(auth.apiUrl + "/b2api/v4/b2_get_upload_url", {
        method: "POST",
        headers: { Authorization: auth.authorizationToken, "Content-Type": "application/json" },
        body: JSON.stringify({ bucketId: auth.bucketId })
      });
      if (!info.ok) throw new Error("Could not obtain Backblaze upload URL.");
      const uploadInfo = await info.json();
      const digest = await crypto.subtle.digest("SHA-1", bytes);
      const sha1 = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
      const uploaded = await fetch(uploadInfo.uploadUrl, {
        method: "POST",
        headers: {
          Authorization: uploadInfo.authorizationToken,
          "X-Bz-File-Name": encodeURIComponent(objectName),
          "Content-Type": type,
          "X-Bz-Content-Sha1": sha1
        },
        body: bytes
      });
      if (!uploaded.ok) throw new Error("Backblaze upload failed for " + original + " (" + uploaded.status + ").");
      results.push({ name: original, status: "uploaded", size: bytes.byteLength });
    }
    return json(request, { ok: true, total: members.length, start, processed: batch.length,
      nextStart: start + batch.length < members.length ? start + batch.length : null, results });
  }

  if (request.method === "GET" && url.pathname === "/api/list") {
    const prefix = url.searchParams.get("prefix") || "";
    if (prefix && (prefix.includes("\\") || prefix.split("/").some(x => x === "." || x === ".."))) {
      return json(request, { error: "Invalid prefix." }, 400);
    }
    const data = await listFiles(auth, prefix);
    return json(request, {
      items: (data.files || []).map(file => ({
        name: file.fileName, size: file.contentLength,
        contentType: file.contentType, uploaded: file.uploadTimestamp,
        url: "/file/" + file.fileName.split("/").map(encodeURIComponent).join("/")
      })),
      nextFileName: data.nextFileName || null
    }, 200, { "Cache-Control": "public, max-age=15" });
  }

  if (request.method === "GET" && url.pathname.startsWith("/file/")) {
    let name;
    try { name = cleanName(url.pathname.slice(6).split("/").map(decodeURIComponent).join("/")); }
    catch { return json(request, { error: "Invalid file name." }, 400); }
    const downloadUrl = auth.downloadUrl + "/file/" + encodeURIComponent(env.B2_BUCKET_NAME) +
      "/" + name.split("/").map(encodeURIComponent).join("/");
    const response = await fetch(downloadUrl, { headers: { Authorization: auth.authorizationToken } });
    if (!response.ok) return json(request, { error: "File not found." }, response.status);
    const headers = new Headers(cors(request));
    headers.set("Content-Type", response.headers.get("Content-Type") || "application/octet-stream");
    headers.set("Cache-Control", "public, max-age=86400, s-maxage=604800");
    headers.set("X-Content-Type-Options", "nosniff");
    headers.set("Content-Disposition", "inline");
    return new Response(request.method === "HEAD" ? null : response.body, { status: 200, headers });
  }

  if (request.method === "POST" && url.pathname === "/api/upload") {
    if (!requireAdmin(request, env)) return json(request, { error: "Unauthorized." }, 401);
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return json(request, { error: "Choose a file to upload." }, 400);
    const suppliedPath = String(form.get("path") || "").trim();
    const rawName = suppliedPath ? suppliedPath.replace(/\/+$/, "") + "/" + file.name : "uploads/" + file.name;
    let name;
    try { name = cleanName(rawName); } catch (e) { return json(request, { error: e.message }, 400); }
    const uploadInfoResponse = await fetch(auth.apiUrl + "/b2api/v4/b2_get_upload_url", {
      method: "POST",
      headers: { Authorization: auth.authorizationToken, "Content-Type": "application/json" },
      body: JSON.stringify({ bucketId: auth.bucketId })
    });
    if (!uploadInfoResponse.ok) throw new Error("Could not obtain a Backblaze upload URL.");
    const uploadInfo = await uploadInfoResponse.json();
    const bytes = await file.arrayBuffer();
    const digest = await crypto.subtle.digest("SHA-1", bytes);
    const sha1 = [...new Uint8Array(digest)].map(b => b.toString(16).padStart(2, "0")).join("");
    const uploaded = await fetch(uploadInfo.uploadUrl, {
      method: "POST",
      headers: {
        Authorization: uploadInfo.authorizationToken,
        "X-Bz-File-Name": encodeURIComponent(name),
        "Content-Type": file.type || "b2/x-auto",
        "X-Bz-Content-Sha1": sha1
      },
      body: bytes
    });
    if (!uploaded.ok) throw new Error("Backblaze upload failed (" + uploaded.status + ").");
    const result = await uploaded.json();
    return json(request, { ok: true, name: result.fileName, fileId: result.fileId,
      url: "/file/" + name.split("/").map(encodeURIComponent).join("/") }, 201);
  }

  if (request.method === "DELETE" && url.pathname === "/api/delete") {
    if (!requireAdmin(request, env)) return json(request, { error: "Unauthorized." }, 401);
    let name;
    try { name = cleanName(url.searchParams.get("name")); }
    catch (e) { return json(request, { error: e.message }, 400); }
    const found = await listFiles(auth, name);
    const file = (found.files || []).find(item => item.fileName === name);
    if (!file) return json(request, { error: "File not found." }, 404);
    const deleted = await fetch(auth.apiUrl + "/b2api/v4/b2_delete_file_version", {
      method: "POST",
      headers: { Authorization: auth.authorizationToken, "Content-Type": "application/json" },
      body: JSON.stringify({ fileName: name, fileId: file.fileId })
    });
    if (!deleted.ok) throw new Error("Backblaze delete failed (" + deleted.status + ").");
    return json(request, { ok: true, deleted: name });
  }

  return json(request, { error: "Not found." }, 404);
}
export default {
  async fetch(request, env) {
    try { return await handle(request, env); }
    catch (error) {
      return json(request, { error: String(error && error.message || error) }, 500);
    }
  }
};
