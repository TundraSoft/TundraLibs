import * as asserts from '@std/asserts';
import { describe, it } from '@tundralibs/compat/test';
import { isPublicIP } from './isPublicIP.ts';

describe('utils.isPublicIP', () => {
  it('IPv4 - should return true for public IPs', () => {
    const publicIPs = [
      '8.8.8.8', // Google DNS
      '1.1.1.1', // Cloudflare DNS
      '104.16.132.229', // Random public IP
      '23.45.67.89', // Another public IP
    ];

    for (const ip of publicIPs) {
      asserts.assert(isPublicIP(ip), `${ip} should be identified as public`);
    }
  });

  it('IPv4 - should return false for reserved / non-routable ranges (SSRF)', () => {
    // Ranges the classifier previously misclassified as public — an
    // allow/deny gate for outbound fetches must treat all of these as blocked.
    const reserved = [
      '100.64.0.1', // CGNAT / shared address space (RFC 6598)
      '100.127.255.255', // CGNAT boundary
      '192.0.0.1', // IETF protocol assignments (RFC 6890)
      '192.0.2.1', // TEST-NET-1 documentation (RFC 5737)
      '198.51.100.1', // TEST-NET-2 documentation (RFC 5737)
      '203.0.113.1', // TEST-NET-3 documentation (RFC 5737)
      '198.18.0.1', // Benchmarking (RFC 2544)
      '198.19.255.255', // Benchmarking boundary
      '224.0.0.1', // Multicast (RFC 5771)
      '239.255.255.255', // Multicast boundary
      '240.0.0.1', // Reserved / future use
      '255.255.255.255', // Limited broadcast
    ];

    for (const ip of reserved) {
      asserts.assert(
        !isPublicIP(ip),
        `${ip} (reserved/non-routable) should not be identified as public`,
      );
    }
  });

  it('IPv4 - should return false for private IPs', () => {
    const privateIPs = [
      '10.0.0.1', // Private network
      '10.255.255.255', // Private network boundary
      '172.16.0.1', // Private network
      '172.31.255.255', // Private network boundary
      '192.168.0.1', // Private network
      '192.168.255.255', // Private network boundary
      '127.0.0.1', // Localhost
      '127.255.255.255', // Localhost boundary
      '169.254.0.1', // Link-local
      '169.254.255.255', // Link-local boundary
      '0.0.0.0', // Current network
      '0.255.255.255', // Current network boundary
    ];

    for (const ip of privateIPs) {
      asserts.assert(!isPublicIP(ip), `${ip} should be identified as private`);
    }
  });

  it('IPv4 - should handle boundary cases', () => {
    // Boundary between private and public ranges
    asserts.assert(
      !isPublicIP('10.255.255.255'),
      'Last IP in 10.0.0.0/8 should be private',
    );
    asserts.assert(
      isPublicIP('11.0.0.0'),
      'First IP after 10.0.0.0/8 should be public',
    );

    asserts.assert(
      !isPublicIP('172.31.255.255'),
      'Last IP in 172.16.0.0/12 should be private',
    );
    asserts.assert(
      isPublicIP('172.32.0.0'),
      'First IP after 172.16.0.0/12 should be public',
    );

    asserts.assert(
      !isPublicIP('192.168.255.255'),
      'Last IP in 192.168.0.0/16 should be private',
    );
    asserts.assert(
      isPublicIP('192.169.0.0'),
      'First IP after 192.168.0.0/16 should be public',
    );
  });

  it('IPv6 - should return true for public IPs', () => {
    const publicIPs = [
      '2606:4700:4700::1111', // Cloudflare DNS
      '2606:4700:4700:0000:0000:0000:0000:1111', // Cloudflare DNS, full form
      '2001:4860:4860::8888', // Google DNS
      '2620:119:35::35', // OpenDNS
      '2a03:2880:f003:c07:face:b00c::2', // Example public IPv6
    ];

    for (const ip of publicIPs) {
      asserts.assert(isPublicIP(ip), `${ip} should be identified as public`);
    }
  });

  it('IPv6 - should return false for private IPs', () => {
    const privateIPs = [
      '::1', // Localhost
      'fe80::1234:5678:9abc', // Link-local
      'fe80::ffff:ffff:ffff:ffff', // Link-local boundary
      'fc00::1', // Unique local
      'fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', // Unique local boundary
    ];

    for (const ip of privateIPs) {
      asserts.assert(!isPublicIP(ip), `${ip} should be identified as private`);
    }
  });

  it('IPv6 - should return false for multicast (ff00::/8)', () => {
    const multicast = [
      'ff02::1', // link-local all-nodes multicast
      'ff05::2', // site-local all-routers multicast
      'ffff::1', // multicast boundary (ff00::/8)
    ];
    for (const ip of multicast) {
      asserts.assert(
        !isPublicIP(ip),
        `${ip} (IPv6 multicast) should not be identified as public`,
      );
    }
  });

  it('IPv6 - should handle different formats', () => {
    // Same IP in different formats should return the same result
    for (
      const ip of [
        '2001:4860:4860:0000:0000:0000:0000:8888',
        '2001:4860:4860::8888',
        '2001:4860:4860::8888'.toUpperCase(),
      ]
    ) {
      asserts.assert(isPublicIP(ip), `${ip} should be identified as public`);
    }
    asserts.assertFalse(isPublicIP('FE80::1'), 'Case should not matter');
  });

  it('IPv6 - should not be bypassed by SSRF vectors', () => {
    // Link-local fe80::/10: addresses above fe80:: that still fall inside the
    // /10 must be treated as private (previously matched only as a string).
    const linkLocal = [
      'fe90::1', // inside fe80::/10
      'fea0::1', // inside fe80::/10
      'febf::1', // last /16 inside fe80::/10
    ];
    for (const ip of linkLocal) {
      asserts.assert(
        !isPublicIP(ip),
        `${ip} (fe80::/10 link-local) should be identified as private`,
      );
    }

    // IPv4-mapped IPv6 (::ffff:a.b.c.d) must inherit the embedded IPv4 status.
    const mappedPrivate = [
      '::ffff:127.0.0.1', // loopback
      '::ffff:192.168.1.1', // RFC 1918
      '::ffff:10.0.0.1', // RFC 1918
    ];
    for (const ip of mappedPrivate) {
      asserts.assert(
        !isPublicIP(ip),
        `${ip} (IPv4-mapped private) should be identified as private`,
      );
    }

    // Loopback in its fully expanded form and the unspecified address.
    asserts.assert(
      !isPublicIP('0:0:0:0:0:0:0:1'),
      'Expanded loopback (0:0:0:0:0:0:0:1) should be identified as private',
    );
    asserts.assert(
      !isPublicIP('::1'),
      'Loopback (::1) should be identified as private',
    );
    asserts.assert(
      !isPublicIP('::'),
      'Unspecified address (::) should not be identified as public',
    );

    // Genuinely public addresses must remain public after the fix.
    asserts.assert(
      isPublicIP('8.8.8.8'),
      '8.8.8.8 should remain public',
    );
    asserts.assert(
      isPublicIP('::ffff:8.8.8.8'),
      '::ffff:8.8.8.8 (IPv4-mapped public) should remain public',
    );
    asserts.assert(
      isPublicIP('2606:4700:4700::1111'),
      '2606:4700:4700::1111 (Cloudflare DNS) should remain public',
    );
  });

  it('should handle invalid inputs', () => {
    const invalidInputs = [
      '', // Empty string
      ' ', // Whitespace
      '256.1.2.3', // Invalid IPv4 octet
      '1.2.3', // Incomplete IPv4
      '1.2.3.4.5', // Too many octets
      '1.2.3.-1', // Negative octet
      '2001:xyz::1', // Invalid IPv6 hex
      '2001::db8::1', // Multiple :: in IPv6
      '2001:db8:1:2:3:4:5:6:7', // Too many segments
      'invalid', // Random string
      '::xxxx::', // Invalid IPv6
      undefined, // Undefined
      null, // Null
      {}, // Object
      [], // Array
      123, // Number
      true, // Boolean
    ];

    for (const input of invalidInputs) {
      // @ts-ignore - Testing invalid inputs
      asserts.assert(
        !isPublicIP(input as string),
        `${input} should be identified as invalid`,
      );
    }
  });

  it('round-3 #1 - classifies mixed IPv6/IPv4 forms on the correct value', () => {
    // isPublicIP operates on the correctly-expanded 128-bit value for mixed
    // addresses with hex groups on both sides of `::`.
    asserts.assertEquals(
      isPublicIP('2606:4700::1:8.8.8.8'),
      true,
      'globally routable mixed address should be public',
    );
    asserts.assertEquals(
      isPublicIP('fc00::1:1.2.3.4'),
      false,
      'unique-local (fc00::/7) mixed address is not public',
    );
  });

  it('IPv6 - special-purpose and IPv4-embedding ranges are not public (#1005)', () => {
    const notPublic: [string, string][] = [
      ['64:ff9b::7f00:1', 'NAT64 64:ff9b::/96 embedding 127.0.0.1, hex'],
      ['64:ff9b::127.0.0.1', 'NAT64 embedding 127.0.0.1, dotted'],
      ['64:ff9b::a9fe:a9fe', 'NAT64 embedding 169.254.169.254'],
      ['64:ff9b::10.0.0.1', 'NAT64 embedding 10.0.0.1'],
      ['64:ff9b::1:8.8.8.8', 'outside 64:ff9b::/96 and 2000::/3'],
      ['::7f00:1', 'IPv4-compatible ::/96, hex'],
      ['::127.0.0.1', 'IPv4-compatible ::/96, dotted'],
      ['::a9fe:a9fe', 'IPv4-compatible embedding 169.254.169.254'],
      ['::8.8.8.8', 'IPv4-compatible is deprecated, even for a public IPv4'],
      ['2002:7f00:1::', '6to4 2002::/16 embedding 127.0.0.1'],
      ['2002:a9fe:a9fe::1', '6to4 embedding 169.254.169.254'],
      ['2002:c0a8:101::1', '6to4 embedding 192.168.1.1'],
      ['2002:c0a8:101::10.0.0.1', '6to4 embedding 192.168.1.1, dotted tail'],
      ['::ffff:0:7f00:1', 'IPv4-translated ::ffff:0:0:0/96, hex'],
      ['::ffff:0:127.0.0.1', 'IPv4-translated, dotted'],
      ['::ffff:7f00:1', 'IPv4-mapped embedding 127.0.0.1, hex'],
      ['64:ff9b:1::1', 'local-use NAT64 64:ff9b:1::/48'],
      ['100::1', 'discard-only 100::/64'],
      ['2001::1', 'Teredo 2001::/32'],
      ['2001:2::1', 'benchmarking 2001:2::/48'],
      ['2001:10::1', 'deprecated ORCHID 2001:10::/28'],
      ['2001:1::4', '2001:1::/32 beyond the three anycast addresses'],
      ['2001:1ff::1', 'last /32 of 2001::/23'],
      ['2001:db8::1', 'documentation 2001:db8::/32'],
      ['3fff::1', 'documentation 3fff::/20'],
      ['3fff:fff::1', 'documentation 3fff::/20 boundary'],
      ['5f00::1', 'SRv6 SIDs 5f00::/16'],
      ['fec0::1', 'deprecated site-local fec0::/10'],
      ['4000::1', 'outside 2000::/3'],
    ];
    for (const [ip, range] of notPublic) {
      asserts.assertFalse(isPublicIP(ip), `${ip} (${range}) is not public`);
    }
  });

  it('IPv6 - global unicast and globally reachable carve-outs stay public', () => {
    const publicIPs: [string, string][] = [
      ['2001:4860:4860::8888', 'Google DNS'],
      ['2606:4700:4700::1111', 'Cloudflare DNS'],
      ['2a00:1450:4001:82a::200e', 'Google web'],
      ['2620:fe::fe', 'Quad9'],
      ['64:ff9b::808:808', 'NAT64 embedding 8.8.8.8, hex'],
      ['64:ff9b::8.8.8.8', 'NAT64 embedding 8.8.8.8, dotted'],
      ['2002:808:808::1', '6to4 embedding 8.8.8.8'],
      ['2001:1::1', 'PCP anycast'],
      ['2001:1::3', 'DNS-SD SRP anycast'],
      ['2001:3::1', 'AMT 2001:3::/32'],
      ['2001:4:112::1', 'AS112-v6 2001:4:112::/48'],
      ['2001:20::1', 'ORCHIDv2 2001:20::/28'],
      ['2001:3f:ffff::1', 'DETs 2001:30::/28 boundary'],
      ['2001:200::1', 'first /32 after 2001::/23'],
      ['3fff:1000::1', 'first address after 3fff::/20'],
    ];
    for (const [ip, label] of publicIPs) {
      asserts.assert(isPublicIP(ip), `${ip} (${label}) should be public`);
    }
  });
});
