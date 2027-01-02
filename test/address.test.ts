import assert from 'node:assert/strict';
import { test } from 'node:test';
import { network } from '../src/address.ts';

test('IPv6 addresses count by their first half, and IPv4 ones in full', () => {
  for (const [ip, expected] of [
    ['1.2.3.4', '1.2.3.4'],
    ['::ffff:1.2.3.4', '1.2.3.4'],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2'],
    ['2001:db8:1:2::9', '2001:db8:1:2'],
    ['2001:db8::1', '2001:db8:0:0'],
    ['::1', '0:0:0:0'],
    ['', ''],
  ]) assert.equal(network(ip), expected);
});
