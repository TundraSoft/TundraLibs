/**
 * HMAC-SHA-256 as hex, for the webhook and the storage links.
 *
 * @module
 */

const bytes = (text: string) => new TextEncoder().encode(text);

const keyOf = (secret: string) =>
  crypto.subtle.importKey(
    'raw',
    bytes(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify'],
  );

export const hmacSign = async (
  secret: string,
  text: string,
): Promise<string> => {
  const signed = await crypto.subtle.sign(
    'HMAC',
    await keyOf(secret),
    bytes(text),
  );
  return [...new Uint8Array(signed)]
    .map((byte) => byte.toString(16).padStart(2, '0')).join('');
};

/** Takes the same time whether the first byte is wrong or the last. */
export const hmacVerify = async (
  secret: string,
  text: string,
  signature: string,
): Promise<boolean> =>
  /^[0-9a-f]{64}$/.test(signature) &&
  await crypto.subtle.verify(
    'HMAC',
    await keyOf(secret),
    Uint8Array.from(signature.match(/../g)!, (pair) => parseInt(pair, 16)),
    bytes(text),
  );
