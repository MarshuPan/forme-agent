import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { buildPlan, parseArguments } from '../release-pipeline.mjs';

test('fast profile has a compact web, binary and bundle plan', () => {
  const config = parseArguments(['--release-id', 'windows-test', '--output-root', resolve(join(tmpdir(), 'pipeline-fast'))]);
  assert.equal(config.profile, 'fast');
  assert.equal(config.target, 'windows-x86_64');
  assert.deepEqual(buildPlan(config), ['check-web', 'build-binaries', 'bundle']);
});

test('release profile requires signing inputs and closes the Windows plan', async () => {
  const root = await mkdtemp(join(tmpdir(), 'forme-pipeline-test-'));
  const values = [
    '--profile', 'release', '--release-id', 'windows-release', '--version', '1.2.3',
    '--toolchain', resolve(join(root, 'toolchain.json')), '--key-file', resolve(join(root, 'release.key')),
    '--key-id', 'test-key', '--compatibility-file', resolve(join(root, 'compatibility.json')),
    '--certificate-thumbprint', '0123456789abcdef0123456789abcdef01234567', '--output-root', resolve(join(root, 'output')),
  ];
  const config = parseArguments(values);
  assert.equal(config.profile, 'release');
  assert.deepEqual(buildPlan(config), ['check-web', 'build-binaries', 'bundle', 'verify-m5', 'native-package', 'signed-release', 'authenticode']);
});

test('fast profile can explicitly refresh generated Web assets or print a plan', () => {
  const config = parseArguments(['--release-id', 'refresh-test', '--refresh-web', '--plan']);
  assert.equal(config.refreshWeb, true);
  assert.equal(config.plan, true);
  assert.deepEqual(buildPlan(config), ['build-web', 'build-binaries', 'bundle']);
});

test('release arguments fail closed for missing trust and unsafe combinations', () => {
  const base = ['--profile', 'release', '--release-id', 'windows-release', '--version', '1.2.3', '--toolchain', resolve('toolchain.json'), '--key-file', resolve('release.key'), '--key-id', 'test-key', '--compatibility-file', resolve('compatibility.json'), '--output-root', resolve('output')];
  assert.throws(() => parseArguments(base), /certificate thumbprint/);
  assert.throws(() => parseArguments([...base, '--certificate-thumbprint', 'bad']), /40 hexadecimal/);
  assert.throws(() => parseArguments([...base, '--certificate-thumbprint', '0123456789abcdef0123456789abcdef01234567', '--allow-dirty']), /cannot allow a dirty tree/);
  assert.throws(() => parseArguments(['--release-id', 'a', '--release-id', 'b']), /duplicate/);
  assert.throws(() => parseArguments(['--target', 'ubuntu2404-x86_64', '--release-id', 'a', '--certificate-thumbprint', '0123456789abcdef0123456789abcdef01234567']), /only valid for Windows/);
  assert.throws(() => parseArguments(['--profile', 'release', '--target', 'ubuntu2404-x86_64', ...base.slice(2), '--certificate-thumbprint', '0123456789abcdef0123456789abcdef01234567']), /currently supports windows/);
});

