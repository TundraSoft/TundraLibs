/**
 * @fileoverview Public IP address detection for IPv4 and IPv6.
 *
 * This module determines whether an IP address is publicly routable or belongs
 * to private, local, or reserved address ranges. IPv4 is checked against the
 * reserved ranges below; IPv6 against the IANA IPv6 Special-Purpose Address
 * Registry, with IPv4-embedding prefixes judged by the embedded address.
 *
 * @module
 *
 * @example
 * ```typescript
 * import { isPublicIP } from '@tundralibs/utils';
 *
 * isPublicIP('8.8.8.8');        // true - Google DNS
 * isPublicIP('192.168.1.1');    // false - private network
 * isPublicIP('2001:4860::8888'); // true - Google IPv6 DNS
 * ```
 */

import {
  expandIPv6,
  IPV4_REGEX,
  IPV6_REGEX,
  isIPv4InRange,
  isValidIPv4,
  isValidIPv6Structure,
} from './ipUtils.ts';

// Define private network ranges as [startIP, CIDR mask]
type IPRange = [string, number];

const ipv4Ranges: IPRange[] = [
  ['0.0.0.0', 8], // Current network (RFC 1122)
  ['10.0.0.0', 8], // Private network (RFC 1918)
  ['100.64.0.0', 10], // Carrier-grade NAT / shared address space (RFC 6598)
  ['127.0.0.0', 8], // Localhost (RFC 1122)
  ['169.254.0.0', 16], // Link-local (RFC 3927)
  ['172.16.0.0', 12], // Private network (RFC 1918)
  ['192.0.0.0', 24], // IETF protocol assignments (RFC 6890)
  ['192.0.2.0', 24], // TEST-NET-1 documentation range (RFC 5737)
  ['192.168.0.0', 16], // Private network (RFC 1918)
  ['198.18.0.0', 15], // Benchmarking (RFC 2544)
  ['198.51.100.0', 24], // TEST-NET-2 documentation range (RFC 5737)
  ['203.0.113.0', 24], // TEST-NET-3 documentation range (RFC 5737)
  ['224.0.0.0', 4], // Multicast (RFC 5771)
  ['240.0.0.0', 4], // Reserved; also covers broadcast 255.255.255.255 (RFC 1112)
];

/**
 * Returns true when an IPv4 address falls inside one of the reserved
 * (private/local) IPv4 ranges, i.e. it is NOT publicly routable.
 */
const isReservedIPv4 = (ip: string): boolean =>
  ipv4Ranges.some(([range, cidr]) => isIPv4InRange(ip, range, cidr));

/** Formats two 16-bit IPv6 groups as the dotted IPv4 address they embed. */
const groupsToIPv4 = (hi: number, lo: number): string =>
  `${hi >>> 8}.${hi & 0xff}.${lo >>> 8}.${lo & 0xff}`;

/**
 * Judges an IPv6 address, given as its eight 16-bit groups, against the IANA
 * IPv6 Special-Purpose Address Registry. Only global unicast (`2000::/3`) and
 * the NAT64 well-known prefix can be public; prefixes that embed an IPv4
 * address are judged by that address.
 */
const isPublicIPv6 = (groups: number[]): boolean => {
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];

  // IPv4-mapped ::ffff:0:0/96 (RFC 4291) and NAT64 64:ff9b::/96 (RFC 6052)
  // carry an IPv4 address in the low 32 bits; that address decides.
  if (
    ((g0 | g1 | g2 | g3 | g4) === 0 && g5 === 0xffff) ||
    (g0 === 0x64 && g1 === 0xff9b && (g2 | g3 | g4 | g5) === 0)
  ) {
    return !isReservedIPv4(groupsToIPv4(g6, g7));
  }

  // Outside 2000::/3 nothing is globally reachable: ::/128, ::1, the
  // IPv4-compatible and IPv4-translated forms, 64:ff9b:1::/48, 100::/64,
  // 5f00::/16, fc00::/7, fe80::/10, fec0::/10, ff00::/8 and unallocated space.
  if ((g0 & 0xe000) !== 0x2000) return false;

  // 6to4 2002::/16 (RFC 3056): the IPv4 address sits in bits 16-47.
  if (g0 === 0x2002) return !isReservedIPv4(groupsToIPv4(g1, g2));
  // Documentation 3fff::/20 (RFC 9637).
  if (g0 === 0x3fff) return g1 >= 0x1000;
  if (g0 !== 0x2001) return true;
  // Documentation 2001:db8::/32 (RFC 3849).
  if (g1 === 0x0db8) return false;
  if (g1 >= 0x0200) return true;

  // 2001::/23 IETF protocol assignments (Teredo, benchmarking, ORCHID, ...)
  // are not public, except the registry's globally reachable entries.
  return (g1 === 1 && (g2 | g3 | g4 | g5 | g6) === 0 && g7 >= 1 && g7 <= 3) || // 2001:1::1-3 anycast
    g1 === 3 || // 2001:3::/32 AMT
    (g1 === 4 && g2 === 0x112) || // 2001:4:112::/48 AS112-v6
    (g1 & 0xffe0) === 0x20; // 2001:20::/28 ORCHIDv2 + 2001:30::/28 DETs
};

/**
 * Checks if an IP address is public (not in private, local, or reserved ranges)
 *
 * IPv6 is public only inside global unicast `2000::/3`, minus the registry's
 * non-global blocks (`2001::/23` bar its globally reachable entries,
 * `2001:db8::/32`, `3fff::/20`). IPv4-mapped (`::ffff:0:0/96`), NAT64
 * (`64:ff9b::/96`) and 6to4 (`2002::/16`) addresses are judged by the IPv4
 * address they embed, in hex or dotted form.
 *
 * @param ip - IP address to check (IPv4 or IPv6)
 * @returns true if the IP is public, false otherwise
 *
 * @example
 * isPublicIP('8.8.8.8') // true (Google DNS)
 * isPublicIP('192.168.1.1') // false (private network)
 * isPublicIP('2001:4860:4860::8888') // true (Google DNS)
 * isPublicIP('fe80::1') // false (link-local)
 * isPublicIP('64:ff9b::127.0.0.1') // false (NAT64 of loopback)
 */
export const isPublicIP = (ip: string): boolean => {
  if (!ip || typeof ip !== 'string') return false;

  ip = ip.trim();

  // IPv4 check
  if (IPV4_REGEX.test(ip)) {
    // Validate each octet is in range 0-255
    if (!isValidIPv4(ip)) return false;

    return !isReservedIPv4(ip);
  }

  // IPv6 check - use regex and additional structure validation
  if (IPV6_REGEX.test(ip) && isValidIPv6Structure(ip)) {
    // Expand to the canonical 8-segment form so every notation (compressed,
    // full, or IPv4-mapped) is compared on equal footing.
    const expandedIP = expandIPv6(ip);
    if (!expandedIP) return false;

    return isPublicIPv6(
      expandedIP.split(':').map((group) => Number.parseInt(group, 16)),
    );
  }

  return false;
};
