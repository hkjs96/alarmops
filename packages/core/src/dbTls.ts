/**
 * Database TLS for the Lambdas (watcher, ingest). Supabase's Postgres certificates chain to the "Supabase Root 2021 CA",
 * which is not in Node's trust store; it is pinned here as a constant (no file loader needed in the bundle).
 * Expires 2031-04-26. Replacing it (Supabase changes the CA, or expiry) is a PR on this constant plus a redeploy.
 */
export const SUPABASE_ROOT_2021_CA = `-----BEGIN CERTIFICATE-----
MIIDxDCCAqygAwIBAgIUbLxMod62P2ktCiAkxnKJwtE9VPYwDQYJKoZIhvcNAQEL
BQAwazELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5l
dyBDYXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJh
c2UgUm9vdCAyMDIxIENBMB4XDTIxMDQyODEwNTY1M1oXDTMxMDQyNjEwNTY1M1ow
azELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5ldyBD
YXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJhc2Ug
Um9vdCAyMDIxIENBMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqQXW
QyHOB+qR2GJobCq/CBmQ40G0oDmCC3mzVnn8sv4XNeWtE5XcEL0uVih7Jo4Dkx1Q
DmGHBH1zDfgs2qXiLb6xpw/CKQPypZW1JssOTMIfQppNQ87K75Ya0p25Y3ePS2t2
GtvHxNjUV6kjOZjEn2yWEcBdpOVCUYBVFBNMB4YBHkNRDa/+S4uywAoaTWnCJLUi
cvTlHmMw6xSQQn1UfRQHk50DMCEJ7Cy1RxrZJrkXXRP3LqQL2ijJ6F4yMfh+Gyb4
O4XajoVj/+R4GwywKYrrS8PrSNtwxr5StlQO8zIQUSMiq26wM8mgELFlS/32Uclt
NaQ1xBRizkzpZct9DwIDAQABo2AwXjALBgNVHQ8EBAMCAQYwHQYDVR0OBBYEFKjX
uXY32CztkhImng4yJNUtaUYsMB8GA1UdIwQYMBaAFKjXuXY32CztkhImng4yJNUt
aUYsMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAB8spzNn+4VU
tVxbdMaX+39Z50sc7uATmus16jmmHjhIHz+l/9GlJ5KqAMOx26mPZgfzG7oneL2b
VW+WgYUkTT3XEPFWnTp2RJwQao8/tYPXWEJDc0WVQHrpmnWOFKU/d3MqBgBm5y+6
jB81TU/RG2rVerPDWP+1MMcNNy0491CTL5XQZ7JfDJJ9CCmXSdtTl4uUQnSuv/Qx
Cea13BX2ZgJc7Au30vihLhub52De4P/4gonKsNHYdbWjg7OWKwNv/zitGDVDB9Y2
CMTyZKG3XEu5Ghl1LEnI3QmEKsqaCLv12BnVjbkSeZsMnevJPs1Ye6TjjJwdik5P
o/bKiIz+Fq8=
-----END CERTIFICATE-----
`;

const SSL_PARAMS = new Set(['sslmode', 'sslrootcert', 'sslcert', 'sslkey', 'sslpassword', 'ssl', 'sslnegotiation', 'uselibpqcompat']);

/**
 * Removes the TLS query parameters from a connection URL; everything else (user, password, host, port, database, other
 * parameters) is kept byte for byte. Needed because pg lets a URL's `sslmode` replace the `ssl` object passed in the
 * settings (the pinned CA would be lost). Never logs; the error does not carry the URL.
 */
export function stripSslParams(url: string): string {
  try { new URL(url); } catch { throw new Error('connection string is not a valid URL'); }
  const hashAt = url.indexOf('#');
  const head = hashAt === -1 ? url : url.slice(0, hashAt);
  const hash = hashAt === -1 ? '' : url.slice(hashAt);
  const q = head.indexOf('?');
  if (q === -1) return url;
  const kept = head.slice(q + 1).split('&').filter((pair) => {
    if (pair === '') return false;
    const raw = pair.split('=')[0] ?? '';
    let key = raw;
    try { key = decodeURIComponent(raw.replace(/\+/g, ' ')); } catch { /* keep raw */ }
    return !SSL_PARAMS.has(key.toLowerCase());
  });
  return head.slice(0, q) + (kept.length ? '?' + kept.join('&') : '') + hash;
}

/**
 * A short, log-safe error code: the first string `code` on the error or its `cause` chain (depth 3) that looks like a
 * code (upper case letters, digits, underscore; 1-64 chars), else 'UNKNOWN'. Never the message.
 */
export function safeErrorCode(e: unknown, depth = 0): string {
  const x = e as { code?: unknown; cause?: unknown } | null | undefined;
  if (typeof x?.code === 'string' && /^[A-Z0-9_]{1,64}$/.test(x.code)) return x.code;
  if (depth < 3 && x?.cause !== undefined && x.cause !== null) return safeErrorCode(x.cause, depth + 1);
  return 'UNKNOWN';
}
