import test from 'node:test';
import assert from 'node:assert/strict';
import { ipKey } from './api.ts';

test('IPv4 is kept as is', () => {
  assert.equal(ipKey('203.0.113.7'), '203.0.113.7');
});

test('IPv4-mapped IPv6 collapses to the IPv4 address', () => {
  assert.equal(ipKey('::ffff:203.0.113.7'), '203.0.113.7');
});

test('addresses in one IPv6 /64 share a key', () => {
  const a = ipKey('2001:db8:1:2:aaaa:bbbb:cccc:dddd');
  const b = ipKey('2001:0db8:0001:0002::1');
  assert.equal(a, b);
  assert.notEqual(a, ipKey('2001:db8:1:3::1'));
});

test('compressed IPv6 expands before the /64 cut', () => {
  assert.equal(ipKey('2001:db8::1'), '2001:db8:0:0::/64');
  assert.equal(ipKey('::1'), '0:0:0:0::/64');
});

test('hex-mapped IPv4 in IPv6 collapses to the IPv4 address', () => {
  assert.equal(ipKey('::ffff:cb00:7107'), '203.0.113.7');
  assert.equal(ipKey('0:0:0:0:0:ffff:203.0.113.7'), '203.0.113.7');
});

test('a port or brackets do not make a new key', () => {
  assert.equal(ipKey('203.0.113.7:51234'), '203.0.113.7');
  assert.equal(ipKey('[2001:db8:1:2::1]:443'), ipKey('2001:db8:1:2::9'));
});

test('an oversized or garbage value is bounded', () => {
  assert.ok(ipKey('x'.repeat(5000)).length <= 64);
  assert.equal(ipKey(''), 'unknown');
});
