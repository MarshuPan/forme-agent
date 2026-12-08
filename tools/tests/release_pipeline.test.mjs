import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { buildPlan, cargoBinaryDirectory, cleanEnvironment, parseArguments, runPipeline, verifyReleaseCompatibility, verifySignedRelease } from '../release-pipeline.mjs';
import { productBinaries } from '../product-binaries.mjs';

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
    '--certificate-thumbprint', '0123456789abcdef0123456789abcdef01234567', '--trust-config', resolve(join(root, 'trust.json')), '--output-root', resolve(join(root, 'output')),
  ];
  const config = parseArguments(values);
  assert.equal(config.profile, 'release');
  assert.deepEqual(buildPlan(config), ['check-web', 'build-binaries', 'bundle', 'verify-m5', 'native-package', 'signed-release', 'verify-signed-release', 'authenticode']);
});

test('fast profile can explicitly refresh generated Web assets or print a plan', () => {
  const config = parseArguments(['--release-id', 'refresh-test', '--refresh-web', '--plan']);
  assert.equal(config.refreshWeb, true);
  assert.equal(config.plan, true);
  assert.deepEqual(buildPlan(config), ['build-web', 'build-binaries', 'bundle']);
});

test('release arguments fail closed for missing trust and unsafe combinations', () => {
  const base = ['--profile', 'release', '--release-id', 'windows-release', '--version', '1.2.3', '--toolchain', resolve('toolchain.json'), '--key-file', resolve('release.key'), '--key-id', 'test-key', '--compatibility-file', resolve('compatibility.json'), '--trust-config', resolve('trust.json'), '--output-root', resolve('output')];
  assert.throws(() => parseArguments(base), /certificate thumbprint/);
  assert.throws(() => parseArguments([...base, '--certificate-thumbprint', 'bad']), /40 hexadecimal/);
  assert.throws(() => parseArguments([...base, '--certificate-thumbprint', '0123456789abcdef0123456789abcdef01234567', '--allow-dirty']), /cannot allow a dirty tree/);
  assert.throws(() => parseArguments(['--release-id', 'a', '--release-id', 'b']), /duplicate/);
  assert.throws(() => parseArguments(['--target', 'ubuntu2404-x86_64', '--release-id', 'a', '--certificate-thumbprint', '0123456789abcdef0123456789abcdef01234567']), /only valid for Windows/);
  assert.throws(() => parseArguments(['--profile', 'release', '--target', 'ubuntu2404-x86_64', ...base.slice(2), '--certificate-thumbprint', '0123456789abcdef0123456789abcdef01234567']), /currently supports windows/);
});

test('release compatibility must match the current configuration and data write schemas', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'forme-compatibility-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const compatibility = {
    schema_version: 1,
    config_range: { schema_version: 1, read_min: 1, read_max: 1, write_version: 1 },
    data_range: { schema_version: 1, read_min: 1, read_max: 10, write_version: 1 },
    minimum_upgrader: 1,
  };
  const path = join(directory, 'compatibility.json');
  await writeFile(path, JSON.stringify(compatibility));
  await assert.rejects(verifyReleaseCompatibility(path), /current schema 10/);
  compatibility.data_range.write_version = 10;
  compatibility.config_range.read_max = 2;
  compatibility.config_range.write_version = 2;
  await writeFile(path, JSON.stringify(compatibility));
  await assert.rejects(verifyReleaseCompatibility(path), /current schema 1/);
  compatibility.config_range.read_max = 1;
  compatibility.config_range.write_version = 1;
  await writeFile(path, JSON.stringify(compatibility));
  assert.deepEqual(await verifyReleaseCompatibility(path), {
    configuration_schema_version: 1,
    data_schema_version: 10,
  });
});

test('fast profile optionally builds a native package without making it release-ready', () => {
  const config = parseArguments(['--release-id', 'native-fast', '--toolchain', resolve('toolchain.json')]);
  assert.deepEqual(buildPlan(config), ['check-web', 'build-binaries', 'bundle', 'native-package']);
});

test('packaging uses only product executables reported by this Cargo build', () => {
  const dir = resolve('target', 'x86_64-pc-windows-gnu', 'release');
  const binaries = productBinaries.map((name) => ({ target: { name }, executable: join(dir, name + '.exe') }));
  assert.equal(cargoBinaryDirectory(binaries, 'windows-x86_64'), dir);
  assert.throws(() => cargoBinaryDirectory(binaries.slice(1), 'windows-x86_64'), /one executable/);
  assert.throws(() => cargoBinaryDirectory([...binaries, binaries[0]], 'windows-x86_64'), /one executable/);
  binaries[0].executable = resolve('target', 'old-release', productBinaries[0] + '.exe');
  assert.throws(() => cargoBinaryDirectory(binaries, 'windows-x86_64'), /different directories/);
});

test('child environment excludes release inputs and Git overrides regardless of casing', () => {
  const filtered = cleanEnvironment({
    PATH: 'system-path', FORME_RELEASE_PRIVATE_KEY: 'key', Forme_RELEASE_KEY_ID: 'id',
    FORME_RELEASE_COMPATIBILITY_JSON: 'compat', FORME_RELEASE_TRUST_CONFIG_JSON: 'trust',
    FORME_CERTIFICATE_PFX_BASE64: 'cert', forme_certificate_pfx_password: 'password',
    FORME_CERTIFICATE_THUMBPRINT: 'pin', git_config_count: '1',
  });
  assert.deepEqual(filtered, { PATH: 'system-path' });
});

test('a changed bundled Host is rejected before running the release verifier', async (t) => {
  const bundle = await mkdtemp(join(tmpdir(), 'forme-bundle-host-'));
  t.after(() => rm(bundle, { recursive: true, force: true }));
  await mkdir(join(bundle, 'bin'));
  await writeFile(join(bundle, 'bin', 'forme-hostd.exe'), 'other');
  const inventory = { files: [{ path: 'bin/forme-hostd.exe', bytes: 5, sha256: '0'.repeat(64) }] };
  await assert.rejects(verifySignedRelease(bundle, inventory), /Bundled Host verifier differs/);
});

test('a clean commit change during the Web check prevents release and records both revisions', async (t) => {
  const temp = await mkdtemp(join(tmpdir(), 'forme-pipeline-drift-'));
  t.after(() => rm(temp, { recursive: true, force: true }));
  const root = join(temp, 'checkout');
  await mkdir(join(root, 'tools'), { recursive: true });
  const changeHead = "import { execFileSync } from 'node:child_process'; execFileSync('git', ['commit', '--allow-empty', '-m', 'change revision']);";
  await writeFile(join(root, 'tools', 'build-web.mjs'), changeHead);
  const git = (...args) => execFileSync('git', args, { cwd: root, env: cleanEnvironment(), windowsHide: true, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Pipeline Test');
  git('config', 'user.email', 'pipeline-test@example.invalid');
  git('config', 'commit.gpgsign', 'false');
  git('add', '.');
  git('commit', '-m', 'initial');
  const original = git('rev-parse', 'HEAD');
  const outputRoot = join(temp, 'output');
  await assert.rejects(runPipeline({ profile: 'release', outputRoot }, root), /same clean Git commit/);
  const receipt = JSON.parse(await readFile(join(outputRoot, 'pipeline-receipt.json'), 'utf8'));
  assert.equal(receipt.release_artifact_ready, false);
  assert.equal(receipt.status, 'fail');
  assert.equal(receipt.source_commit, original);
  assert.notEqual(receipt.source_commit_after, original);
  assert.equal(receipt.source_commit_after, git('rev-parse', 'HEAD'));
  assert.equal(receipt.dirty_after, false);
  assert.deepEqual(receipt.steps.map((step) => step.id), ['check-web']);
});

