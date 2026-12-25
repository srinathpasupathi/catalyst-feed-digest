'use strict';

const net = require('node:net');

// Not public, from the IANA special-purpose address registries.
const blockedV4 = new net.BlockList();
for (const range of [
  '0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16',
  '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24', '192.88.99.0/24', '192.168.0.0/16',
  '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/4', '240.0.0.0/4'
]) {
  const [address, bits] = range.split('/');
  blockedV4.addSubnet(address, Number(bits), 'ipv4');
}

// Public IPv6 is 2000::/3. Everything else is blocked, which covers loopback,
// link-local, private and the forms that carry an IPv4 address inside.
const publicV6 = new net.BlockList();
publicV6.addSubnet('2000::', 3, 'ipv6');
const blockedV6 = new net.BlockList();
for (const [address, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) {
  blockedV6.addSubnet(address, bits, 'ipv6');
}

function isPublicAddress(address) {
  const family = net.isIP(address);
  if (family === 4) return !blockedV4.check(address, 'ipv4');
  if (family === 6) return publicV6.check(address, 'ipv6') && !blockedV6.check(address, 'ipv6');
  return false;
}

module.exports = { isPublicAddress };
