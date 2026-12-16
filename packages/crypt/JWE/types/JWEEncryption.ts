/**
 * Content encryption (`enc`) a JWE may use: AES-GCM with a 128-, 192- or
 * 256-bit key (RFC 7518 §5.3). The key must be exactly 16, 24 or 32 bytes.
 *
 * Chromium-based browsers refuse 192-bit AES keys, so `'A192GCM'` fails there
 * with reason `UNSUPPORTED_RUNTIME`.
 *
 * @see {@link https://www.rfc-editor.org/rfc/rfc7518#section-5.3} RFC 7518 §5.3
 */
export type JWEEncryption = 'A128GCM' | 'A192GCM' | 'A256GCM';
