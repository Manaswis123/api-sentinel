const dns = require("node:dns").promises;
const http = require("node:http");
const https = require("node:https");
const net = require("node:net");

const MAX_REDIRECTS = 3;
const MAX_ALLOWED_REDIRECTS = 10;
const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_DNS_TIMEOUT_MS = 5_000;
const MAX_HEADERS = 20;
const MAX_HEADER_NAME_LENGTH = 100;
const MAX_HEADER_VALUE_LENGTH = 2000;

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

const BLOCKED_HOSTNAMES = new Set([
    "localhost",
    "metadata.google.internal",
    "metadata.goog",
    "metadata",
]);

const FORBIDDEN_REQUEST_HEADERS = new Set([
    "host",
    "content-length",
    "transfer-encoding",
    "connection",
    "keep-alive",
    "upgrade",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
]);

const CROSS_ORIGIN_SAFE_HEADERS = new Set([
    "accept",
    "accept-language",
]);

function ipv4ToInt(ip) {
    const parts = ip.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
        return null;
    }
    return ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3];
}

function isBlockedIpv4(ip) {
    const int = ipv4ToInt(ip);
    if (int === null) return true;

    const ranges = [
        [0x00000000, 0x00ffffff], // 0.0.0.0/8 ("this" network)
        [0x0a000000, 0x0affffff], // 10.0.0.0/8 (RFC1918)
        [0x64400000, 0x647fffff], // 100.64.0.0/10 (CGNAT)
        [0x7f000000, 0x7fffffff], // 127.0.0.0/8 (loopback)
        [0xa9fe0000, 0xa9feffff], // 169.254.0.0/16 (link-local & cloud metadata)
        [0xac100000, 0xac1fffff], // 172.16.0.0/12 (RFC1918)
        [0xc0000000, 0xc00000ff], // 192.0.0.0/24 (IETF protocol assignments)
        [0xc0000200, 0xc00002ff], // 192.0.2.0/24 (TEST-NET-1)
        [0xc0a80000, 0xc0a8ffff], // 192.168.0.0/16 (RFC1918)
        [0xc6120000, 0xc613ffff], // 198.18.0.0/15 (benchmarking)
        [0xc6336400, 0xc63364ff], // 198.51.100.0/24 (TEST-NET-2)
        [0xcb007100, 0xcb0071ff], // 203.0.113.0/24 (TEST-NET-3)
        [0xe0000000, 0xffffffff], // 224.0.0.0/4 multicast + 240.0.0.0/4 reserved + broadcast
    ];

    return ranges.some(([start, end]) => int >= start && int <= end);
}

function hasIpv6ZoneId(raw) {
    return String(raw || "").includes("%");
}

function expandIpv6(raw) {
    if (hasIpv6ZoneId(raw)) return null;
    const ip = String(raw).toLowerCase();
    const lastColon = ip.lastIndexOf(":");
    let normalized = ip;

    if (ip.includes(".") && lastColon !== -1) {
        const ipv4Part = ip.slice(lastColon + 1);
        const int = ipv4ToInt(ipv4Part);
        if (int === null) return null;
        const high = ((int >>> 16) & 0xffff).toString(16);
        const low = (int & 0xffff).toString(16);
        normalized = `${ip.slice(0, lastColon)}:${high}:${low}`;
    }

    const halves = normalized.split("::");
    if (halves.length > 2) return null;

    const left = halves[0] ? halves[0].split(":").filter(Boolean) : [];
    const right = halves.length === 2 && halves[1] ? halves[1].split(":").filter(Boolean) : [];
    const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;

    if (missing < 0 || (halves.length === 1 && left.length !== 8)) return null;

    const groups = [...left, ...Array(missing).fill("0"), ...right];
    if (groups.length !== 8) return null;

    const parsed = groups.map((g) => {
        if (!/^[0-9a-f]{1,4}$/.test(g)) return NaN;
        return parseInt(g, 16);
    });
    return parsed.some(Number.isNaN) ? null : parsed;
}

function groupsToIpv4(high, low) {
    return [
        (high >>> 8) & 0xff,
        high & 0xff,
        (low >>> 8) & 0xff,
        low & 0xff,
    ].join(".");
}

function isBlockedIpv6(ip) {
    if (hasIpv6ZoneId(ip)) return true;
    const groups = expandIpv6(ip);
    if (!groups) return true;

    const first = groups[0];

    // ::/128 (unspecified) and ::1/128 (loopback) and deprecated ::/96 (IPv4-compatible, RFC 4291)
    if (groups.slice(0, 6).every((g) => g === 0)) return true;

    // ::ffff:0:0/96 (IPv4-mapped IPv6) — check embedded IPv4
    if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
        return isBlockedIpv4(groupsToIpv4(groups[6], groups[7]));
    }

    // ::ffff:0:0:0/96 (IPv4-translated, RFC 2765)
    if (groups.slice(0, 4).every((g) => g === 0) && groups[4] === 0xffff && groups[5] === 0) {
        return true;
    }

    // 64:ff9b:1::/48 (local-use NAT64, RFC 8215)
    if (first === 0x0064 && groups[1] === 0xff9b && groups[2] === 0x0001) return true;

    // 64:ff9b::/96 (well-known NAT64, RFC 6052) — strict 96-bit prefix check
    if (
        first === 0x0064 &&
        groups[1] === 0xff9b &&
        groups[2] === 0 &&
        groups[3] === 0 &&
        groups[4] === 0 &&
        groups[5] === 0
    ) {
        return isBlockedIpv4(groupsToIpv4(groups[6], groups[7]));
    }

    // 100::/64 (discard-only, RFC 6666)
    if (first === 0x0100 && groups[1] === 0 && groups[2] === 0 && groups[3] === 0) return true;

    // 2001:0000::/32 (Teredo transition mechanism)
    if (first === 0x2001 && groups[1] === 0x0000) return true;

    // 2001:2::/48 (benchmarking, RFC 5180)
    if (first === 0x2001 && groups[1] === 0x0002 && groups[2] === 0) return true;

    // 2001:10::/28 (deprecated ORCHID, RFC 4843) and 2001:20::/28 (ORCHIDv2, RFC 7343)
    if (first === 0x2001 && ((groups[1] & 0xfff0) === 0x0010 || (groups[1] & 0xfff0) === 0x0020)) return true;

    // 2001:db8::/32 (documentation, RFC 3849)
    if (first === 0x2001 && groups[1] === 0x0db8) return true;

    // 2002::/16 (6to4 transition mechanism)
    if (first === 0x2002) return true;

    // 3fff::/20 (documentation, RFC 9637)
    if (first === 0x3fff && (groups[1] & 0xf000) === 0) return true;

    // 5f00::/16 (SRv6 SIDs, RFC 9602)
    if (first === 0x5f00) return true;

    // fc00::/7 (unique local addresses)
    if ((first & 0xfe00) === 0xfc00) return true;

    // fe80::/10 (link-local)
    if ((first & 0xffc0) === 0xfe80) return true;

    // fec0::/10 (deprecated site-local, RFC 3879)
    if ((first & 0xffc0) === 0xfec0) return true;

    // ff00::/8 (multicast)
    if ((first & 0xff00) === 0xff00) return true;

    return false;
}

function isBlockedIp(rawIp) {
    const ip = String(rawIp || "").replace(/^\[|\]$/g, "").trim();
    if (!ip || hasIpv6ZoneId(ip)) return true;
    const version = net.isIP(ip);
    if (version === 4) return isBlockedIpv4(ip);
    if (version === 6) return isBlockedIpv6(ip);
    return true;
}

function isBlockedHostname(rawHostname) {
    const hostname = String(rawHostname || "").replace(/^\[|\]$/g, "").trim().toLowerCase().replace(/\.+$/, "");
    if (!hostname || hasIpv6ZoneId(hostname)) return true;
    if (BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith(".localhost") || hostname.endsWith(".local")) {
        return true;
    }
    if (net.isIP(hostname)) {
        return isBlockedIp(hostname);
    }
    return false;
}

function isSafeBaseUrlFormat(rawUrl) {
    try {
        const url = new URL(rawUrl);
        if (!["http:", "https:"].includes(url.protocol)) {
            return { ok: false, message: "Use an HTTP or HTTPS URL" };
        }
        if (url.username || url.password) {
            return { ok: false, message: "Base URL must not contain embedded credentials" };
        }
        if (hasIpv6ZoneId(url.hostname)) {
            return { ok: false, message: "IPv6 zone identifiers are not allowed" };
        }
        if (isBlockedHostname(url.hostname)) {
            return { ok: false, message: "Base URL host is not allowed (private or local addresses are blocked)" };
        }
        return { ok: true, url };
    } catch {
        return { ok: false, message: "Invalid base URL" };
    }
}

function normalizeEndpointPath(rawPath) {
    if (typeof rawPath !== "string") {
        return { ok: false, message: "Endpoint path must be a string" };
    }
    const trimmed = rawPath.trim();
    if (!trimmed) {
        return { ok: false, message: "Endpoint path is required" };
    }
    if (/[\u0000-\u001f\u007f]/.test(trimmed)) {
        return { ok: false, message: "Endpoint path contains invalid control characters" };
    }
    if (trimmed.includes("\\")) {
        return { ok: false, message: "Endpoint path must not contain backslashes" };
    }
    if (trimmed.startsWith("//")) {
        return { ok: false, message: "Endpoint path must be a relative path, not a protocol-relative URL" };
    }
    if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) {
        return { ok: false, message: "Endpoint path must be a relative path without a URL scheme" };
    }
    return { ok: true, path: trimmed.startsWith("/") ? trimmed : `/${trimmed}` };
}

function buildEndpointUrl(baseUrl, path) {
    const baseCheck = isSafeBaseUrlFormat(baseUrl);
    if (!baseCheck.ok) throw new Error(baseCheck.message);

    const pathCheck = normalizeEndpointPath(path);
    if (!pathCheck.ok) throw new Error(pathCheck.message);

    const cleanBase = baseCheck.url.toString().replace(/\/+$/, "");
    const resolved = new URL(pathCheck.path.replace(/^\/+/, ""), `${cleanBase}/`);

    if (!["http:", "https:"].includes(resolved.protocol) || resolved.origin !== baseCheck.url.origin) {
        throw new Error("Endpoint path must resolve to the same origin as the project base URL");
    }

    return resolved;
}

function createTimeoutError(message) {
    const error = new Error(message);
    error.name = "TimeoutError";
    error.code = "ETIMEDOUT";
    return error;
}

function normalizeAbortError(reason, timeoutMs) {
    if (reason && (reason.name === "TimeoutError" || reason.code === "ETIMEDOUT")) {
        return createTimeoutError(`Request timed out after ${timeoutMs}ms`);
    }
    if (reason instanceof Error) return reason;
    return createTimeoutError(`Request timed out after ${timeoutMs}ms`);
}

function raceWithTimeoutAndSignal(promise, { timeoutMs, timeoutMessage, signal }) {
    if (signal?.aborted) {
        promise.catch(() => {});
        return Promise.reject(normalizeAbortError(signal.reason, timeoutMs));
    }

    return new Promise((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(createTimeoutError(timeoutMessage));
        }, timeoutMs);
        timer.unref?.();

        const onAbort = () => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(normalizeAbortError(signal.reason, timeoutMs));
        };

        const cleanup = () => {
            clearTimeout(timer);
            signal?.removeEventListener?.("abort", onAbort);
        };

        signal?.addEventListener?.("abort", onAbort, { once: true });

        promise.then(
            (value) => {
                if (settled) return;
                settled = true;
                cleanup();
                resolve(value);
            },
            (error) => {
                if (settled) return;
                settled = true;
                cleanup();
                reject(error);
            }
        );
    });
}

async function validateAndResolvePublicUrl(urlInput, options = {}) {
    const url = urlInput instanceof URL ? urlInput : new URL(String(urlInput));
    if (!["http:", "https:"].includes(url.protocol)) {
        throw new Error("Blocked URL protocol: only HTTP and HTTPS are allowed");
    }
    if (url.username || url.password) {
        throw new Error("Blocked URL: embedded credentials are not allowed");
    }

    const hostname = url.hostname.replace(/^\[|\]$/g, "").trim().toLowerCase();
    if (hasIpv6ZoneId(hostname)) {
        throw new Error("Blocked target host: IPv6 zone identifiers are not allowed");
    }
    if (isBlockedHostname(hostname)) {
        throw new Error(`Blocked target host: ${hostname}`);
    }

    const literalVersion = net.isIP(hostname);
    if (literalVersion !== 0) {
        if (isBlockedIp(hostname)) {
            throw new Error(`Blocked target IP address: ${hostname}`);
        }
        return { url, hostname, address: hostname, family: literalVersion };
    }

    const lookup = options.lookup || dns.lookup;
    const dnsTimeoutMs = validatePositiveTimeout(options.dnsTimeoutMs ?? DEFAULT_DNS_TIMEOUT_MS, "dnsTimeoutMs");

    const lookupPromise = Promise.resolve().then(() => lookup(hostname, { all: true, verbatim: true }));
    const records = await raceWithTimeoutAndSignal(lookupPromise, {
        timeoutMs: dnsTimeoutMs,
        timeoutMessage: `DNS lookup timed out after ${dnsTimeoutMs}ms for ${hostname}`,
        signal: options.signal,
    });

    const list = Array.isArray(records) ? records : (records ? [records] : []);
    if (!list.length) {
        throw new Error(`Could not resolve host: ${hostname}`);
    }
    for (const record of list) {
        if (!record?.address || isBlockedIp(record.address)) {
            throw new Error(`Blocked target IP address resolved for ${hostname}`);
        }
    }

    const chosen = list[0];
    const family = net.isIP(chosen.address) || chosen.family;
    if (family !== 4 && family !== 6) {
        throw new Error(`Blocked target IP address resolved for ${hostname}`);
    }

    return { url, hostname, address: chosen.address, family };
}

async function validatePublicUrl(urlInput, options = {}) {
    const resolved = await validateAndResolvePublicUrl(urlInput, options);
    return resolved.url;
}

function validateEndpointHeaders(headers) {
    if (headers === undefined) return { ok: true };
    const entries = Object.entries(headers);
    if (entries.length > MAX_HEADERS) {
        return { ok: false, message: `At most ${MAX_HEADERS} custom headers are allowed` };
    }
    for (const [key, value] of entries) {
        const name = key.trim();
        if (!name || name.length > MAX_HEADER_NAME_LENGTH) {
            return { ok: false, message: `Header name must be 1-${MAX_HEADER_NAME_LENGTH} characters` };
        }
        if (!/^[!#$%&'*+\-.^_`|~0-9a-zA-Z]+$/.test(name)) {
            return { ok: false, message: `Invalid header name: ${name}` };
        }
        if (name.includes(".") || name.startsWith("$")) {
            return { ok: false, message: `Header name "${name}" cannot contain "." or start with "$"` };
        }
        if (FORBIDDEN_REQUEST_HEADERS.has(name.toLowerCase())) {
            return { ok: false, message: `Header "${name}" is not allowed` };
        }
        if (value.length > MAX_HEADER_VALUE_LENGTH || /[\r\n\u0000]/.test(value)) {
            return { ok: false, message: `Invalid value for header "${name}"` };
        }
    }
    return { ok: true };
}

function sanitizeOutgoingHeaders(rawHeaders) {
    const input = rawHeaders instanceof Map ? Object.fromEntries(rawHeaders) : (rawHeaders || {});
    const out = {};
    for (const [key, value] of Object.entries(input)) {
        const name = String(key).trim();
        if (!name || FORBIDDEN_REQUEST_HEADERS.has(name.toLowerCase())) continue;
        if (/[\r\n\u0000]/.test(String(value))) continue;
        out[name] = String(value);
    }
    return out;
}

function stripSensitiveHeaders(headers) {
    const next = {};
    for (const [key, value] of Object.entries(headers || {})) {
        if (CROSS_ORIGIN_SAFE_HEADERS.has(key.toLowerCase())) {
            next[key] = value;
        }
    }
    return next;
}

function validateMaxRedirects(value) {
    if (!Number.isInteger(value) || value < 0 || value > MAX_ALLOWED_REDIRECTS) {
        throw new Error(`Invalid maxRedirects value: must be an integer between 0 and ${MAX_ALLOWED_REDIRECTS}`);
    }
    return value;
}

function validatePositiveTimeout(value, label) {
    if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) {
        throw new Error(`Invalid ${label} value: must be a positive number`);
    }
    return value;
}

function createPinnedLookup(pinnedAddress, pinnedFamily) {
    return function pinnedLookup(_hostname, opts, callback) {
        const cb = typeof opts === "function" ? opts : callback;
        const options = typeof opts === "object" && opts !== null ? opts : {};
        if (options.all) {
            process.nextTick(() => cb(null, [{ address: pinnedAddress, family: pinnedFamily }]));
        } else {
            process.nextTick(() => cb(null, pinnedAddress, pinnedFamily));
        }
    };
}

function createHeaderReader(rawHeaders) {
    const normalized = new Map();
    for (const [key, value] of Object.entries(rawHeaders || {})) {
        normalized.set(key.toLowerCase(), Array.isArray(value) ? value.join(", ") : String(value));
    }
    return {
        get(name) {
            const value = normalized.get(String(name).toLowerCase());
            return value === undefined ? null : value;
        },
    };
}

function pinnedHttpRequest(resolved, { method = "GET", headers = {}, signal, timeoutMs = DEFAULT_TIMEOUT_MS, requestImpl }) {
    const { url, hostname, address, family } = resolved;
    const isHttps = url.protocol === "https:";
    const defaultRequest = isHttps ? https.request : http.request;
    const sendRequest = requestImpl || defaultRequest;
    const isIpLiteral = net.isIP(hostname) !== 0;

    const cleanHeaders = {};
    for (const [key, value] of Object.entries(headers || {})) {
        if (key.toLowerCase() === "host") continue;
        cleanHeaders[key] = value;
    }
    cleanHeaders.Host = url.port ? `${url.hostname}:${url.port}` : url.hostname;

    const requestOptions = {
        protocol: url.protocol,
        hostname,
        port: url.port || (isHttps ? 443 : 80),
        path: `${url.pathname}${url.search}`,
        method,
        headers: cleanHeaders,
        agent: false, // Never reuse pooled sockets across DNS resolutions
        lookup: createPinnedLookup(address, family),
        ...(isHttps && !isIpLiteral ? { servername: hostname } : {}),
    };

    if (signal?.aborted) {
        return Promise.reject(normalizeAbortError(signal.reason, timeoutMs));
    }

    return new Promise((resolve, reject) => {
        let settled = false;
        let req;

        const cleanup = () => {
            signal?.removeEventListener?.("abort", onAbort);
        };

        const fail = (error) => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(error);
        };

        const onAbort = () => {
            const err = normalizeAbortError(signal.reason, timeoutMs);
            if (req) req.destroy(err);
            fail(err);
        };

        signal?.addEventListener?.("abort", onAbort, { once: true });

        try {
            req = sendRequest(requestOptions, (res) => {
                if (settled) {
                    res.on("error", () => {});
                    res.destroy();
                    return;
                }
                settled = true;
                cleanup();

                let cancelled = false;
                resolve({
                    status: res.statusCode || 0,
                    headers: createHeaderReader(res.headers),
                    body: {
                        cancel: async () => {
                            if (cancelled) return;
                            cancelled = true;
                            res.on("error", () => {});
                            res.destroy();
                        },
                    },
                });
            });
        } catch (error) {
            fail(error);
            return;
        }

        req.on("error", (error) => {
            fail(signal?.aborted ? normalizeAbortError(signal.reason, timeoutMs) : error);
        });

        req.end();
    });
}

function buildCombinedSignal(callerSignal, timeoutMs) {
    const timeoutSignal = AbortSignal.timeout(timeoutMs);
    if (!callerSignal) return timeoutSignal;
    return AbortSignal.any([callerSignal, timeoutSignal]);
}

async function safeFetch(initialUrl, fetchOptions = {}, dependencies = {}) {
    const maxRedirects = validateMaxRedirects(dependencies.maxRedirects ?? MAX_REDIRECTS);
    const timeoutMs = validatePositiveTimeout(dependencies.timeoutMs ?? DEFAULT_TIMEOUT_MS, "timeoutMs");
    const dnsTimeoutMs = validatePositiveTimeout(dependencies.dnsTimeoutMs ?? DEFAULT_DNS_TIMEOUT_MS, "dnsTimeoutMs");
    const lookup = dependencies.lookup;
    const combinedSignal = buildCombinedSignal(fetchOptions.signal, timeoutMs);
    const deadline = Date.now() + timeoutMs;

    let currentHeaders = { ...(fetchOptions.headers || {}) };
    let method = (fetchOptions.method || "GET").toUpperCase();
    let currentUrl = initialUrl instanceof URL ? new URL(initialUrl.toString()) : new URL(String(initialUrl));
    const visited = new Set([currentUrl.toString()]);

    for (let redirects = 0; redirects <= maxRedirects; redirects += 1) {
        const remainingMs = Math.max(1, deadline - Date.now());
        if (combinedSignal.aborted) {
            throw normalizeAbortError(combinedSignal.reason, timeoutMs);
        }

        const resolved = await validateAndResolvePublicUrl(currentUrl, {
            lookup,
            signal: combinedSignal,
            dnsTimeoutMs: Math.min(dnsTimeoutMs, remainingMs),
        });

        const response = dependencies.fetchImpl
            ? await dependencies.fetchImpl(
                resolved.url,
                {
                    ...fetchOptions,
                    method,
                    headers: currentHeaders,
                    signal: combinedSignal,
                    redirect: "manual",
                },
                {
                    pinnedAddress: resolved.address,
                    pinnedFamily: resolved.family,
                }
            )
            : await pinnedHttpRequest(resolved, {
                method,
                headers: currentHeaders,
                signal: combinedSignal,
                timeoutMs,
                requestImpl: dependencies.requestImpl,
            });

        const isRedirect = REDIRECT_STATUS_CODES.has(response.status);
        const location = isRedirect ? response.headers?.get?.("location") : null;

        if (!isRedirect || !location) {
            return response;
        }

        await response.body?.cancel?.();

        if (redirects >= maxRedirects) {
            throw new Error(`Too many redirects (exceeded ${maxRedirects})`);
        }

        const nextUrl = new URL(location, currentUrl);
        const nextKey = nextUrl.toString();
        if (visited.has(nextKey)) {
            throw new Error(`Redirect cycle detected: ${nextKey}`);
        }
        visited.add(nextKey);

        if (nextUrl.origin !== currentUrl.origin) {
            currentHeaders = stripSensitiveHeaders(currentHeaders);
        }
        if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
            method = "GET";
        }
        currentUrl = nextUrl;
    }

    throw new Error(`Too many redirects (exceeded ${maxRedirects})`);
}

module.exports = {
    MAX_REDIRECTS,
    MAX_ALLOWED_REDIRECTS,
    DEFAULT_TIMEOUT_MS,
    DEFAULT_DNS_TIMEOUT_MS,
    REDIRECT_STATUS_CODES,
    MAX_HEADERS,
    FORBIDDEN_REQUEST_HEADERS,
    CROSS_ORIGIN_SAFE_HEADERS,
    isBlockedIp,
    isBlockedHostname,
    hasIpv6ZoneId,
    isSafeBaseUrlFormat,
    normalizeEndpointPath,
    buildEndpointUrl,
    validatePublicUrl,
    validateAndResolvePublicUrl,
    validateEndpointHeaders,
    sanitizeOutgoingHeaders,
    stripSensitiveHeaders,
    createPinnedLookup,
    pinnedHttpRequest,
    safeFetch,
};
