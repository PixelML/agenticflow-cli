import { lookup } from "node:dns/promises";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP, type LookupFunction } from "node:net";

function parseIpv4(address: string): number[] | null {
  const parts = address.split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => Number(part));
  if (octets.some((value) => !Number.isInteger(value) || value < 0 || value > 255)) return null;
  return octets;
}

function parseIpv6(address: string): number[] | null {
  if (address.includes("%")) return null;
  const halves = address.toLowerCase().split("::");
  if (halves.length > 2) return null;

  const parsePart = (part: string): number[] | null => {
    if (part === "") return [];
    const words: number[] = [];
    const tokens = part.split(":");
    for (let index = 0; index < tokens.length; index += 1) {
      const token = tokens[index];
      if (token.includes(".")) {
        if (index !== tokens.length - 1) return null;
        const ipv4 = parseIpv4(token);
        if (!ipv4) return null;
        words.push((ipv4[0] << 8) | ipv4[1], (ipv4[2] << 8) | ipv4[3]);
        continue;
      }
      if (!/^[0-9a-f]{1,4}$/i.test(token)) return null;
      words.push(Number.parseInt(token, 16));
    }
    return words;
  };

  const left = parsePart(halves[0]);
  const right = halves.length === 2 ? parsePart(halves[1]) : [];
  if (!left || !right) return null;
  if (halves.length === 1) return left.length === 8 ? left : null;
  if (left.length + right.length >= 8) return null;
  return [...left, ...new Array<number>(8 - left.length - right.length).fill(0), ...right];
}

function embeddedIpv4(words: number[]): string | null {
  // IPv4-mapped (::ffff:a.b.c.d) and the well-known NAT64 prefix can both
  // reach an IPv4 destination, including loopback and link-local metadata.
  const mapped = words.slice(0, 5).every((word) => word === 0) && words[5] === 0xffff;
  const nat64 = words[0] === 0x64 && words[1] === 0xff9b &&
    words.slice(2, 6).every((word) => word === 0);
  if (!mapped && !nat64) return null;
  return [words[6] >> 8, words[6] & 0xff, words[7] >> 8, words[7] & 0xff].join(".");
}

/** True unless the address is globally routable unicast. */
export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) {
    const octets = parseIpv4(address);
    if (!octets) return true;
    const [a, b] = octets;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    // IETF protocol assignments, documentation, benchmarking, deprecated
    // relay space, multicast and the reserved 240/4 block.
    if (a === 192 && b === 0 && octets[2] === 0) return true;
    if (a === 192 && b === 0 && octets[2] === 2) return true;
    if (a === 192 && b === 88 && octets[2] === 99) return true;
    if (a === 198 && (b === 18 || b === 19)) return true;
    if (a === 198 && b === 51 && octets[2] === 100) return true;
    if (a === 203 && b === 0 && octets[2] === 113) return true;
    if (a >= 224) return true;
    return false;
  }
  if (family === 6) {
    const words = parseIpv6(address);
    if (!words) return true;
    const mappedIpv4 = embeddedIpv4(words);
    if (mappedIpv4) return isPrivateAddress(mappedIpv4);

    // Allow only the currently allocated global-unicast 2000::/3 space, then
    // reject special-purpose ranges inside it. This excludes unspecified,
    // loopback, unique-local, link-local, multicast and unallocated space.
    if ((words[0] & 0xe000) !== 0x2000) return true;
    // 2001::/23 contains protocol assignments including Teredo.
    if (words[0] === 0x2001 && words[1] <= 0x01ff) return true;
    // 2001:2::/48 benchmarking and ORCHIDv1/ORCHIDv2.
    if (words[0] === 0x2001 && (words[1] === 0x0002 ||
      (words[1] >= 0x0010 && words[1] <= 0x002f))) return true;
    // 2001:db8::/32 and 3fff::/20 documentation.
    if (words[0] === 0x2001 && words[1] === 0x0db8) return true;
    if ((words[0] & 0xfff0) === 0x3ff0) return true;
    // 6to4 and the SRv6 SID block are transitional/special-use space.
    if (words[0] === 0x2002 || words[0] === 0x5f00) return true;
    return false;
  }
  return true;
}

export interface CallbackUrlPolicy {
  /** Allow callbacks to loopback/private addresses (opt-in). */
  allowPrivate?: boolean;
  /** Resolver override, primarily for tests. */
  resolveHost?: (host: string) => Promise<string[]>;
}

interface ResolvedCallbackUrl {
  url: URL;
  pinnedAddress?: string;
}

const CALLBACK_TIMEOUT_MS = 15_000;
const CALLBACK_RESPONSE_LIMIT = 64 * 1024;

async function defaultResolveHost(host: string): Promise<string[]> {
  const results = await lookup(host, { all: true, verbatim: true });
  return results.map((entry) => entry.address);
}

/**
 * Resolve and validate a callback, retaining an address to pin at connect time.
 *
 * Rejects non-HTTP schemes, embedded credentials, and destinations that
 * resolve to loopback, private, link-local or cloud metadata addresses so the
 * gateway cannot be used as an SSRF proxy.
 */
async function resolveSafeCallbackUrl(
  raw: string,
  policy: CallbackUrlPolicy = {},
): Promise<ResolvedCallbackUrl> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("Invalid callback_url: expected an absolute URL.");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new Error("Invalid callback_url: only http and https are supported.");
  }
  if (url.username || url.password) {
    throw new Error("Invalid callback_url: credentials in URLs are not allowed.");
  }

  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) throw new Error("Invalid callback_url: missing host.");
  const privateByPolicy = policy.allowPrivate === true;

  let pinnedAddress: string | undefined;
  if (!privateByPolicy) {
    if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
      throw new Error("Refusing callback_url to a local host. Use --allow-private-callbacks to opt in.");
    }
    let addresses: string[];
    if (isIP(host)) {
      addresses = [host];
    } else {
      try {
        addresses = await (policy.resolveHost ?? defaultResolveHost)(host);
      } catch {
        throw new Error(`Refusing callback_url: could not resolve '${host}'.`);
      }
    }
    if (addresses.length === 0) {
      throw new Error(`Refusing callback_url: could not resolve '${host}'.`);
    }
    for (const address of addresses) {
      if (isPrivateAddress(address)) {
        throw new Error(
          `Refusing callback_url to private address ${address}. Use --allow-private-callbacks to opt in.`,
        );
      }
    }
    // The request below uses this validated address directly for the socket
    // lookup. Re-resolving here would allow DNS rebinding between validation
    // and the outbound connection.
    pinnedAddress = addresses[0];
  }

  return { url, pinnedAddress };
}

/** Validate a callback URL and return its normalized form. */
export async function assertSafeCallbackUrl(
  raw: string,
  policy: CallbackUrlPolicy = {},
): Promise<string> {
  return (await resolveSafeCallbackUrl(raw, policy)).url.toString();
}

/** Build a socket lookup that can only return the already-validated address. */
export function createPinnedLookup(address: string): LookupFunction {
  const family = isIP(address);
  if (family !== 4 && family !== 6) {
    throw new Error(`Cannot pin callback lookup to invalid address '${address}'.`);
  }
  return (_hostname, options, callback) => {
    if (options.all) {
      callback(null, [{ address, family }]);
      return;
    }
    callback(null, address, family);
  };
}

/**
 * POST JSON to a callback without a validation/connect DNS gap.
 *
 * Redirects are not followed. Responses are bounded so a callback endpoint
 * cannot hold a Gateway request open or exhaust memory with its body.
 */
export async function postJsonToSafeCallback(
  raw: string,
  payload: unknown,
  policy: CallbackUrlPolicy = {},
): Promise<void> {
  const { url, pinnedAddress } = await resolveSafeCallbackUrl(raw, policy);
  const body = JSON.stringify(payload);
  const signal = AbortSignal.timeout(CALLBACK_TIMEOUT_MS);

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error) => {
      if (settled) return;
      settled = true;
      if (error) reject(error);
      else resolve();
    };
    const request = url.protocol === "https:" ? httpsRequest : httpRequest;
    const req = request(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Content-Length": String(Buffer.byteLength(body)),
        Connection: "close",
      },
      ...(pinnedAddress ? { lookup: createPinnedLookup(pinnedAddress) } : {}),
      signal,
    }, (res) => {
      let received = 0;
      res.on("data", (chunk: Buffer) => {
        received += chunk.byteLength;
        if (received > CALLBACK_RESPONSE_LIMIT) {
          req.destroy(new Error("Callback response was too large."));
        }
      });
      res.on("end", () => {
        const status = res.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          finish(new Error(`Callback endpoint returned HTTP ${status}.`));
        } else {
          finish();
        }
      });
      res.on("error", (error) => finish(error));
    });
    req.on("error", (error) => finish(error));
    req.end(body);
  });
}
