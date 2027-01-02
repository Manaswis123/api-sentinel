const test = require("node:test");
const assert = require("node:assert/strict");
const { EventEmitter } = require("node:events");
const http = require("node:http");
const {
    isBlockedIp,
    isBlockedHostname,
    hasIpv6ZoneId,
    isSafeBaseUrlFormat,
    normalizeEndpointPath,
    buildEndpointUrl,
    validatePublicUrl,
    validateEndpointHeaders,
    sanitizeOutgoingHeaders,
    stripSensitiveHeaders,
    pinnedHttpRequest,
    safeFetch,
} = require("./urlSafety");

function resolveLookupOption(lookupFn, hostname, opts = {}) {
    return new Promise((resolve, reject) => {
        lookupFn(hostname, opts, (err, address, family) => {
            if (err) reject(err);
            else resolve({ address, family });
        });
    });
}

function createMockRequest(responseHandler) {
    return (options, callback) => {
        const req = new EventEmitter();
        req.destroyed = false;
        req.destroy = (err) => {
            req.destroyed = true;
            if (err) process.nextTick(() => req.emit("error", err));
        };
        req.end = () => {
            const spec = responseHandler(options, req);
            if (!spec) return; // intentionally hang (for timeout tests)
            const res = new EventEmitter();
            res.statusCode = spec.status ?? 200;
            res.headers = spec.headers || {};
            res.destroy = () => { spec.onCancel?.(); };
            process.nextTick(() => callback(res));
        };
        return req;
    };
}

test("isBlockedIp blocks private, loopback, link-local, metadata, and mapped IPv6 addresses", () => {
    for (const ip of [
        "127.0.0.1",
        "127.255.255.254",
        "0.0.0.0",
        "10.0.0.1",
        "172.16.0.1",
        "172.31.255.255",
        "192.168.1.10",
        "169.254.169.254",
        "100.64.0.1",
        "224.0.0.1",
        "::1",
        "::",
        "fc00::1",
        "fd12:3456::1",
        "fe80::1",
        "::ffff:127.0.0.1",
        "::ffff:169.254.169.254",
        "::ffff:7f00:1",
    ]) {
        assert.equal(isBlockedIp(ip), true, `expected ${ip} to be blocked`);
    }
});

test("isBlockedIp blocks 6to4, Teredo, NAT64, zone IDs, and deprecated/reserved IPv6 ranges", () => {
    for (const ip of [
        "2002:7f00:0001::", // 6to4 embedding 127.0.0.1
        "2002:a9fe:a9fe::", // 6to4 embedding 169.254.169.254
        "2002:5db8:d822::", // 6to4 blocked unconditionally
        "2001:0000:4136:e378:8000:63bf:3fff:fdd2", // Teredo
        "64:ff9b::127.0.0.1", // well-known NAT64 -> loopback
        "64:ff9b::7f00:1", // well-known NAT64 hex -> loopback
        "64:ff9b:1::1", // local-use NAT64 (RFC 8215)
        "64:ff9b:1::93.184.216.34", // local-use NAT64 blocked unconditionally
        "::8.8.8.8", // deprecated IPv4-compatible
        "::ffff:0:127.0.0.1", // IPv4-translated (RFC 2765)
        "100::1", // discard-only
        "2001:2::1", // benchmarking
        "2001:10::1", // ORCHID
        "2001:20::1", // ORCHIDv2
        "2001:db8::1", // documentation (RFC 3849)
        "3fff::1", // documentation (RFC 9637)
        "5f00::1", // SRv6 SIDs
        "fec0::1", // deprecated site-local
        "fe80::1%eth0", // zone ID on link-local
        "2606:2800:220:1:248:1893:25c8:1946%eth0", // zone ID on public IP
        "::1%25lo0", // URL-encoded zone ID
    ]) {
        assert.equal(isBlockedIp(ip), true, `expected ${ip} to be blocked`);
    }

    assert.equal(hasIpv6ZoneId("fe80::1%25eth0"), true);
    assert.equal(hasIpv6ZoneId("2606:2800:220:1:248:1893:25c8:1946"), false);

    // Well-known NAT64 embedding a public IPv4 is allowed; exact /96 prefix mask doesn't misclassify 64:ff9b:2::
    assert.equal(isBlockedIp("64:ff9b::93.184.216.34"), false);
    assert.equal(isBlockedIp("64:ff9b:2::7f00:1"), false);
});

test("isBlockedIp allows public IPv4 and IPv6 addresses", () => {
    for (const ip of ["8.8.8.8", "1.1.1.1", "93.184.216.34", "2001:4860:4860::8888", "2606:2800:220:1:248:1893:25c8:1946"]) {
        assert.equal(isBlockedIp(ip), false, `expected ${ip} to be allowed`);
    }
});

test("isBlockedHostname blocks localhost, metadata domains, and zone IDs", () => {
    assert.equal(isBlockedHostname("localhost"), true);
    assert.equal(isBlockedHostname("sub.localhost"), true);
    assert.equal(isBlockedHostname("metadata.google.internal"), true);
    assert.equal(isBlockedHostname("printer.local"), true);
    assert.equal(isBlockedHostname("127.0.0.1"), true);
    assert.equal(isBlockedHostname("2606:2800:220:1:248:1893:25c8:1946%25eth0"), true);
    assert.equal(isBlockedHostname("api.example.com"), false);
});

test("isSafeBaseUrlFormat rejects non-HTTP(S), credentials, zone IDs, and local/private hosts", () => {
    assert.equal(isSafeBaseUrlFormat("https://api.example.com").ok, true);
    assert.equal(isSafeBaseUrlFormat("http://api.example.com:8080/v1").ok, true);
    assert.equal(isSafeBaseUrlFormat("ftp://api.example.com").ok, false);
    assert.equal(isSafeBaseUrlFormat("https://user:pass@api.example.com").ok, false);
    assert.equal(isSafeBaseUrlFormat("http://127.0.0.1:5000").ok, false);
    assert.equal(isSafeBaseUrlFormat("http://localhost:3000").ok, false);
    assert.equal(isSafeBaseUrlFormat("http://169.254.169.254/latest/meta-data/").ok, false);
    assert.equal(isSafeBaseUrlFormat("http://[2002:7f00:0001::]/").ok, false);
    assert.equal(isSafeBaseUrlFormat("not a url").ok, false);
});

test("normalizeEndpointPath enforces safe relative paths", () => {
    assert.deepEqual(normalizeEndpointPath("/health"), { ok: true, path: "/health" });
    assert.deepEqual(normalizeEndpointPath("v1/users?active=true"), { ok: true, path: "/v1/users?active=true" });
    assert.equal(normalizeEndpointPath("https://evil.example/steal").ok, false);
    assert.equal(normalizeEndpointPath("http://169.254.169.254/").ok, false);
    assert.equal(normalizeEndpointPath("//evil.example/path").ok, false);
    assert.equal(normalizeEndpointPath("/a\\b").ok, false);
    assert.equal(normalizeEndpointPath("/health\r\nX-Inject: 1").ok, false);
    assert.equal(normalizeEndpointPath("   ").ok, false);
});

test("buildEndpointUrl preserves base origin and blocks scheme overrides", () => {
    assert.equal(buildEndpointUrl("https://api.example.com/v1", "/health").toString(), "https://api.example.com/v1/health");
    assert.equal(buildEndpointUrl("https://api.example.com/", "status?ok=1").toString(), "https://api.example.com/status?ok=1");
    assert.throws(() => buildEndpointUrl("https://api.example.com", "https://evil.example/x"), /relative path/);
    assert.throws(() => buildEndpointUrl("http://127.0.0.1:8080", "/health"), /not allowed/);
});

test("validatePublicUrl blocks DNS resolving to private IPs", async () => {
    await assert.rejects(
        () => validatePublicUrl("https://rebind.example/health", {
            lookup: async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.5", family: 4 }],
        }),
        /Blocked target (host|IP)/
    );

    const url = await validatePublicUrl("https://public.example/health", {
        lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    });
    assert.equal(url.hostname, "public.example");
});

test("validateEndpointHeaders and sanitizeOutgoingHeaders block forbidden, MongoDB-unsafe, and CRLF headers", () => {
    assert.equal(validateEndpointHeaders({ "X-Api-Key": "abc", "X_Custom_1": "ok", Authorization: "Bearer tok" }).ok, true);
    assert.equal(validateEndpointHeaders({ Host: "evil.com" }).ok, false);
    assert.equal(validateEndpointHeaders({ "X.Dot": "val" }).ok, false);
    assert.match(validateEndpointHeaders({ "X.Dot": "val" }).message, /cannot contain "\." or start with "\$"/);
    assert.equal(validateEndpointHeaders({ "$Bad": "val" }).ok, false);
    assert.match(validateEndpointHeaders({ "$Bad": "val" }).message, /cannot contain "\." or start with "\$"/);
    assert.equal(validateEndpointHeaders({ "X-Bad": "a\r\nb" }).ok, false);
    assert.equal(validateEndpointHeaders(Object.fromEntries(Array.from({ length: 21 }, (_, i) => [`X-H-${i}`, "1"]))).ok, false);

    assert.deepEqual(
        sanitizeOutgoingHeaders(new Map([["X-Ok", "yes"], ["Host", "bad"], ["X-CRLF", "a\nb"]])),
        { "X-Ok": "yes" }
    );
});

test("stripSensitiveHeaders keeps only the explicit safe-header allowlist", () => {
    const stripped = stripSensitiveHeaders({
        Authorization: "Bearer secret",
        Cookie: "sid=123",
        "Proxy-Authorization": "Basic abc",
        "X-Api-Key": "key-1",
        "X-Auth-Token": "tok-1",
        "X-Custom-Secret": "shh",
        "X-Partner-Id": "partner-42",
        "X-Keep": "ok",
        Accept: "application/json",
        "Accept-Language": "en-US",
    });

    assert.deepEqual(stripped, {
        Accept: "application/json",
        "Accept-Language": "en-US",
    });
});

test("pinnedHttpRequest actually connects to the pinned IP while preserving Host header", async (t) => {
    let receivedHost = null;
    let receivedPath = null;
    const server = http.createServer((req, res) => {
        receivedHost = req.headers.host;
        receivedPath = req.url;
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.end("ok");
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));

    const { port } = server.address();
    const res = await pinnedHttpRequest(
        {
            url: new URL(`http://rebind-proof.invalid:${port}/health?check=1`),
            hostname: "rebind-proof.invalid",
            address: "127.0.0.1",
            family: 4,
        },
        { method: "GET", headers: { "X-Test": "yes" }, timeoutMs: 2000 }
    );

    assert.equal(res.status, 200);
    assert.equal(receivedHost, `rebind-proof.invalid:${port}`);
    assert.equal(receivedPath, "/health?check=1");
    await res.body.cancel();
});

test("safeFetch prevents DNS rebinding TOCTOU by pinning validated IP without re-resolving", async () => {
    let dnsCalls = 0;
    let capturedOptions = null;

    const res = await safeFetch(
        "https://rebind.example/health",
        { method: "GET", headers: { "X-Keep": "1" } },
        {
            lookup: async () => {
                dnsCalls += 1;
                // First call returns public IP; a second call would flip to loopback!
                return dnsCalls === 1
                    ? [{ address: "93.184.216.34", family: 4 }]
                    : [{ address: "127.0.0.1", family: 4 }];
            },
            requestImpl: createMockRequest((options) => {
                capturedOptions = options;
                return { status: 200 };
            }),
        }
    );

    assert.equal(res.status, 200);
    assert.equal(dnsCalls, 1);
    assert.equal(capturedOptions.agent, false);
    assert.equal(capturedOptions.headers.Host, "rebind.example");
    assert.equal(capturedOptions.servername, "rebind.example");

    const singleLookup = await resolveLookupOption(capturedOptions.lookup, "rebind.example");
    assert.deepEqual(singleLookup, { address: "93.184.216.34", family: 4 });
    const allLookup = await resolveLookupOption(capturedOptions.lookup, "rebind.example", { all: true });
    assert.deepEqual(allLookup, { address: [{ address: "93.184.216.34", family: 4 }], family: undefined });
});

test("safeFetch pins every redirect hop independently and strips all custom headers cross-origin", async () => {
    const hops = [];
    const lookupMap = {
        "a.example": "93.184.216.34",
        "b.example": "1.1.1.1",
    };

    const res = await safeFetch(
        "https://a.example/start",
        {
            method: "GET",
            headers: {
                Authorization: "Bearer secret",
                Cookie: "sid=abc",
                "Proxy-Authorization": "Basic xyz",
                "X-Api-Key": "k1",
                "X-Auth-Token": "t1",
                "X-Partner-Id": "partner-42",
                "X-Keep": "yes",
                Accept: "application/json",
                "Accept-Language": "en-US",
            },
        },
        {
            lookup: async (hostname) => [{ address: lookupMap[hostname], family: 4 }],
            requestImpl: createMockRequest((options) => {
                hops.push(options);
                if (hops.length === 1) {
                    return {
                        status: 302,
                        headers: { location: "https://b.example/final" },
                    };
                }
                return { status: 200 };
            }),
        }
    );

    assert.equal(res.status, 200);
    assert.equal(hops.length, 2);

    const hop1Ip = await resolveLookupOption(hops[0].lookup, "a.example");
    const hop2Ip = await resolveLookupOption(hops[1].lookup, "b.example");
    assert.equal(hop1Ip.address, "93.184.216.34");
    assert.equal(hop2Ip.address, "1.1.1.1");
    assert.equal(hops[1].headers.Host, "b.example");
    assert.equal(hops[1].servername, "b.example");

    assert.equal(hops[0].headers.Authorization, "Bearer secret");
    assert.equal(hops[0].headers["X-Partner-Id"], "partner-42");
    assert.equal(hops[1].headers.Authorization, undefined);
    assert.equal(hops[1].headers.Cookie, undefined);
    assert.equal(hops[1].headers["Proxy-Authorization"], undefined);
    assert.equal(hops[1].headers["X-Api-Key"], undefined);
    assert.equal(hops[1].headers["X-Auth-Token"], undefined);
    assert.equal(hops[1].headers["X-Partner-Id"], undefined);
    assert.equal(hops[1].headers["X-Keep"], undefined);
    assert.equal(hops[1].headers.Accept, "application/json");
    assert.equal(hops[1].headers["Accept-Language"], "en-US");
});

test("safeFetch strips custom headers on scheme or port change, and preserves them same-origin", async () => {
    const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
    const baseHeaders = {
        Authorization: "Bearer secret",
        "X-Partner-Id": "partner-42",
        Accept: "application/json",
        "Accept-Language": "en-US",
    };

    // Scheme change (http -> https)
    const schemeHops = [];
    await safeFetch("http://same.example/start", { method: "GET", headers: baseHeaders }, {
        lookup: publicLookup,
        requestImpl: createMockRequest((options) => {
            schemeHops.push(options);
            return schemeHops.length === 1
                ? { status: 301, headers: { location: "https://same.example/end" } }
                : { status: 200 };
        }),
    });
    assert.equal(schemeHops[1].headers.Authorization, undefined);
    assert.equal(schemeHops[1].headers["X-Partner-Id"], undefined);
    assert.equal(schemeHops[1].headers.Accept, "application/json");
    assert.equal(schemeHops[1].headers["Accept-Language"], "en-US");

    // Port change (:8080 -> :8443)
    const portHops = [];
    await safeFetch("https://same.example:8080/start", { method: "GET", headers: baseHeaders }, {
        lookup: publicLookup,
        requestImpl: createMockRequest((options) => {
            portHops.push(options);
            return portHops.length === 1
                ? { status: 302, headers: { location: "https://same.example:8443/end" } }
                : { status: 200 };
        }),
    });
    assert.equal(portHops[1].headers.Authorization, undefined);
    assert.equal(portHops[1].headers["X-Partner-Id"], undefined);
    assert.equal(portHops[1].headers.Accept, "application/json");

    // Same origin (same scheme, hostname, port)
    const sameHops = [];
    await safeFetch("https://same.example/start", { method: "GET", headers: baseHeaders }, {
        lookup: publicLookup,
        requestImpl: createMockRequest((options) => {
            sameHops.push(options);
            return sameHops.length === 1
                ? { status: 302, headers: { location: "/end" } }
                : { status: 200 };
        }),
    });
    assert.equal(sameHops[1].headers.Authorization, "Bearer secret");
    assert.equal(sameHops[1].headers["X-Partner-Id"], "partner-42");
    assert.equal(sameHops[1].headers.Accept, "application/json");
    assert.equal(sameHops[1].headers["Accept-Language"], "en-US");
});

test("safeFetch blocks redirects to private IPs and detects redirect cycles", async () => {
    let cancelled = false;

    await assert.rejects(
        () => safeFetch(
            "https://start.example/check",
            { method: "GET" },
            {
                lookup: async (host) => host === "169.254.169.254"
                    ? [{ address: "169.254.169.254", family: 4 }]
                    : [{ address: "93.184.216.34", family: 4 }],
                requestImpl: createMockRequest(() => ({
                    status: 302,
                    headers: { location: "http://169.254.169.254/latest/meta-data/" },
                    onCancel: () => { cancelled = true; },
                })),
            }
        ),
        /Blocked target (host|IP)/
    );
    assert.equal(cancelled, true);

    let cycleHits = 0;
    await assert.rejects(
        () => safeFetch(
            "https://loop.example/a",
            { method: "GET" },
            {
                maxRedirects: 5,
                lookup: async () => [{ address: "93.184.216.34", family: 4 }],
                requestImpl: createMockRequest((options) => {
                    cycleHits += 1;
                    return {
                        status: 302,
                        headers: { location: options.path === "/a" ? "/b" : "/a" },
                    };
                }),
            }
        ),
        /Redirect cycle detected/
    );
    assert.equal(cycleHits, 2);
});

test("safeFetch only follows standard redirect status codes and validates maxRedirects", async () => {
    const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
    for (const status of [300, 304, 305]) {
        let calls = 0;
        const res = await safeFetch(
            "https://std.example/item",
            { method: "GET" },
            {
                lookup: publicLookup,
                requestImpl: createMockRequest(() => {
                    calls += 1;
                    return { status, headers: { location: "https://other.example/x" } };
                }),
            }
        );
        assert.equal(res.status, status);
        assert.equal(calls, 1);
    }

    for (const bad of [-1, 1.5, NaN, 11]) {
        await assert.rejects(
            () => safeFetch("https://std.example/", {}, { maxRedirects: bad, lookup: publicLookup }),
            /Invalid maxRedirects/
        );
    }
});

test("safeFetch enforces DNS and request timeouts with consistent error messages", async () => {
    await assert.rejects(
        () => safeFetch(
            "https://slow-dns.example/health",
            { method: "GET" },
            {
                dnsTimeoutMs: 40,
                timeoutMs: 2000,
                lookup: () => new Promise(() => {}), // never resolves
                requestImpl: createMockRequest(() => ({ status: 200 })),
            }
        ),
        /DNS lookup timed out after 40ms for slow-dns\.example/
    );

    let destroyed = false;
    await assert.rejects(
        () => safeFetch(
            "https://slow-http.example/health",
            { method: "GET" },
            {
                timeoutMs: 50,
                dnsTimeoutMs: 500,
                lookup: async () => [{ address: "93.184.216.34", family: 4 }],
                requestImpl: (options, cb) => {
                    const req = createMockRequest(() => null)(options, cb);
                    const originalDestroy = req.destroy;
                    req.destroy = (err) => { destroyed = true; originalDestroy(err); };
                    return req;
                },
            }
        ),
        /Request timed out after 50ms/
    );
    assert.equal(destroyed, true);
});
