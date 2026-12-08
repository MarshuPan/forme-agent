#!/usr/bin/env node
// Reproducible release workflow for the reviewed product packaging stages.
// This orchestrator never installs a package, publishes an artifact, or copies
// a private key into the output directory.
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { buildBundle, targets } from './build-product-bundle.mjs';
import { buildNativePackage } from './build-native-package.mjs';
import { signBundle } from './sign-product-release.mjs';
import { signWindowsPackage } from './sign-windows-package.mjs';
import { fileDigest } from './native-package/inputs.mjs';
import { productBinaries } from './product-binaries.mjs';

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pipelineTargets = new Set(Object.keys(targets));
const profiles = new Set(['fast', 'release']);
const stores = new Set(['CurrentUser', 'LocalMachine']);
const execute = promisify(execFile);
const secretEnvironmentKeys = new Set([
  'FORME_RELEASE_PRIVATE_KEY',
  'FORME_RELEASE_KEY_ID',
  'FORME_RELEASE_COMPATIBILITY_JSON',
  'FORME_RELEASE_TRUST_CONFIG_JSON',
  'FORME_CERTIFICATE_PFX_BASE64',
  'FORME_CERTIFICATE_PFX_PASSWORD',
  'FORME_CERTIFICATE_THUMBPRINT',
]);
const sha = (value) => createHash('sha256').update(value).digest('hex');
const slash = (value) => value.split(sep).join('/');

function invalid(message = 'Invalid release pipeline arguments') {
  return new Error(message);
}

function absolute(value, label) {
  if (typeof value !== 'string' || !value || !isAbsolute(value) || /[\x00-\x1f%"'`$]/.test(value)) throw invalid(`${label} must be an absolute path`);
  return resolve(value);
}

export function parseArguments(args) {
  const values = { profile: 'fast', target: 'windows-x86_64', version: '0.1.0', allowDirty: false, plan: false, refreshWeb: false };
  const names = new Map([
    ['--profile', 'profile'], ['--target', 'target'], ['--release-id', 'releaseId'],
    ['--version', 'version'], ['--toolchain', 'toolchain'], ['--output-root', 'outputRoot'],
    ['--rust-target', 'rustTarget'], ['--key-file', 'keyFile'], ['--key-id', 'keyId'],
    ['--compatibility-file', 'compatibilityFile'], ['--certificate-thumbprint', 'certificateThumbprint'],
    ['--store-location', 'storeLocation'], ['--trust-config', 'trustConfig'],
  ]);
  const seen = new Set();
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--plan' || argument === '--refresh-web') {
      const key = argument === '--plan' ? 'plan' : 'refreshWeb';
      if (values[key]) throw invalid(`Duplicate ${argument}`);
      values[key] = true;
      continue;
    }
    if (argument === '--allow-dirty') {
      if (values.allowDirty) throw invalid('Duplicate --allow-dirty');
      values.allowDirty = true;
      continue;
    }
    const name = names.get(argument);
    if (!name || seen.has(name)) throw invalid(`Unknown or duplicate pipeline argument: ${argument}`);
    const value = args[++index];
    if (!value || value.startsWith('--')) throw invalid(`Missing value for ${argument}`);
    values[name] = value;
    seen.add(name);
  }
  if (!profiles.has(values.profile)) throw invalid('Profile must be fast or release');
  if (!pipelineTargets.has(values.target)) throw invalid('Unknown packaging target');
  if (typeof values.releaseId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(values.releaseId)) {
    throw invalid('Release id is required and must be a safe identifier');
  }
  if (!/^(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})\.(0|[1-9][0-9]{0,4})$/.test(values.version)) throw invalid('Version must be major.minor.patch');
  values.outputRoot = resolve(values.outputRoot ?? join(repository, 'target', 'product-bundles', `${values.releaseId}-pipeline`));
  for (const key of ['toolchain', 'keyFile', 'compatibilityFile', 'trustConfig']) if (values[key]) values[key] = absolute(values[key], key);
  if (values.storeLocation && !stores.has(values.storeLocation)) throw invalid('Store location must be CurrentUser or LocalMachine');
  if (values.certificateThumbprint && !/^[0-9A-Fa-f]{40}$/.test(values.certificateThumbprint.replace(/[ -]/g, ''))) throw invalid('Certificate thumbprint must be exactly 40 hexadecimal characters');
  if (values.profile === 'release') {
    if (values.allowDirty) throw invalid('Release profile cannot allow a dirty tree');
    if (values.target !== 'windows-x86_64') throw invalid('Release profile currently supports windows-x86_64');
    if (values.refreshWeb) throw invalid('Release profile requires committed Web assets and cannot refresh them');
    if (!values.toolchain || !values.keyFile || !values.keyId || !values.compatibilityFile) throw invalid('Release profile requires toolchain, key file, key id and compatibility file');
    if (values.target === 'windows-x86_64' && !values.certificateThumbprint) throw invalid('Windows release profile requires a certificate thumbprint');
    if (!values.trustConfig) throw invalid('Release profile requires an independently provisioned --trust-config');
  }
  if (values.target !== 'windows-x86_64' && values.certificateThumbprint) throw invalid('Certificate thumbprint is only valid for Windows');
  return values;
}

export function buildPlan(config) {
  const steps = [config.refreshWeb ? 'build-web' : 'check-web', 'build-binaries', 'bundle'];
  if (config.profile === 'release') steps.push('verify-m5');
  if (config.toolchain) steps.push('native-package');
  if (config.profile === 'release') steps.push('signed-release', 'verify-signed-release', 'authenticode');
  return steps;
}

async function sourceSchemaVersion(root, relativePath, name, pattern) {
  const source = await readFile(join(root, relativePath), 'utf8');
  const matches = [...source.matchAll(pattern)];
  if (matches.length !== 1) throw invalid(`Could not determine ${name} from the current source tree`);
  const version = Number(matches[0][1]);
  if (!Number.isSafeInteger(version) || version < 1) throw invalid(`Current ${name} is invalid`);
  return version;
}

export async function verifyReleaseCompatibility(compatibilityFile, root = repository) {
  let compatibility;
  try {
    compatibility = JSON.parse(await readFile(compatibilityFile, 'utf8'));
  } catch {
    throw invalid('Release compatibility input is unreadable');
  }
  const configVersion = await sourceSchemaVersion(
    root,
    'crates/protocol/src/product_config.rs',
    'configuration schema version',
    /const\s+PRODUCT_CONFIG_SCHEMA_VERSION\s*:\s*SchemaVersion\s*=\s*SchemaVersion\((\d+)\)\s*;/g,
  );
  const dataVersion = await sourceSchemaVersion(
    root,
    'crates/store/src/sqlite.rs',
    'data schema version',
    /const\s+DATABASE_SCHEMA_VERSION\s*:\s*i64\s*=\s*(\d+)\s*;/g,
  );
  for (const [label, range, current] of [
    ['configuration', compatibility?.config_range, configVersion],
    ['data', compatibility?.data_range, dataVersion],
  ]) {
    const writeVersion = range?.write_version;
    if (writeVersion !== current || range?.read_min > current || range?.read_max < current) {
      throw invalid(`Release ${label} compatibility does not cover current schema ${current}`);
    }
  }
  return { configuration_schema_version: configVersion, data_schema_version: dataVersion };
}

export function cleanEnvironment(environment = process.env) {
  return Object.fromEntries(Object.entries(environment).filter(([key]) => {
    const name = key.toUpperCase();
    return !name.startsWith('GIT_CONFIG_') && !secretEnvironmentKeys.has(name);
  }));
}

async function noLinks(path, missing = false) {
  let current = resolve(path);
  for (;;) {
    try {
      if ((await lstat(current)).isSymbolicLink()) throw invalid('Release pipeline paths cannot contain symbolic links');
    } catch (error) {
      if (error.code !== 'ENOENT' || !missing) throw error;
    }
    const parent = dirname(current);
    if (parent === current) return;
    current = parent;
  }
}

async function sourceState(root) {
  const options = { cwd: root, env: cleanEnvironment(), windowsHide: true };
  const head = await execute('git', ['rev-parse', 'HEAD'], options);
  const status = await execute('git', ['status', '--porcelain=v1', '--untracked-files=normal'], options);
  return { commit: head.stdout.trim(), dirty: status.stdout.length > 0 };
}

function checkReleaseSource(current, commit) {
  if (current.commit !== commit || current.dirty) throw invalid('Release profile requires the same clean Git commit throughout packaging');
}

async function runCommand(id, program, args, root, logPath, onLine) {
  const started = Date.now();
  const hash = createHash('sha256');
  const log = createWriteStream(logPath, { flags: 'a' });
  let result;
  try {
    result = await new Promise((resolveResult, reject) => {
      const child = spawn(program, args, { cwd: root, env: cleanEnvironment(), shell: false, windowsHide: true });
      if (onLine) createInterface({ input: child.stdout, crlfDelay: Infinity }).on('line', onLine);
      let bytes = 0;
      const write = (chunk) => { bytes += chunk.length; hash.update(chunk); log.write(chunk); };
      child.stdout.on('data', write); child.stderr.on('data', write);
      child.once('error', reject);
      child.once('close', (code) => resolveResult({ code, bytes }));
    });
  } finally {
    await new Promise((resolveClose) => log.end(resolveClose));
  }
  const step = { id, status: result.code === 0 ? 'pass' : 'fail', duration_ms: Date.now() - started, output_bytes: result.bytes, output_sha256: `sha256:${hash.digest('hex')}` };
  if (result.code !== 0) throw Object.assign(invalid(`${id} failed with exit code ${result.code}`), { step });
  return step;
}

export function cargoBinaryDirectory(artifacts, target) {
  const directories = new Set();
  for (const name of productBinaries) {
    const matching = artifacts.filter((artifact) => artifact.target.name === name);
    const executable = matching[0]?.executable;
    if (matching.length !== 1 || !isAbsolute(executable ?? '') || basename(executable) !== name + targets[target].extension) {
      throw invalid(`Cargo must identify one executable for ${name} on ${target}`);
    }
    directories.add(dirname(executable));
  }
  if (directories.size !== 1) throw invalid('Cargo reported product executables in different directories');
  return [...directories][0];
}

async function runAction(id, action, logPath, steps) {
  const started = Date.now();
  try {
    const value = await action();
    const bytes = Buffer.from(JSON.stringify(value));
    await writeFile(logPath, `${bytes.toString('utf8')}\n`, { flag: 'a' });
    steps.push({ id, status: 'pass', duration_ms: Date.now() - started, output_bytes: bytes.length, output_sha256: `sha256:${sha(bytes)}` });
    return value;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'pipeline action failed';
    await writeFile(logPath, `${message}\n`, { flag: 'a' });
    throw Object.assign(invalid(`${id} failed: ${message}`), { step: { id, status: 'fail', duration_ms: Date.now() - started } });
  }
}

export async function verifySignedRelease(bundle, inventory, signed, trustConfig, digest) {
  const verifierPath = 'bin/forme-hostd.exe';
  const file = inventory.files.find((entry) => entry.path === verifierPath);
  const verifier = join(bundle, verifierPath);
  if (!file || await fileDigest(verifier, file.bytes) !== file.sha256) {
    throw invalid('Bundled Host verifier differs from the build inventory');
  }
  const { stdout } = await execute(verifier, ['--verify-release', signed, '--trust-config', trustConfig, '--target', 'windows_x86_64'], {
    windowsHide: true, env: cleanEnvironment(), maxBuffer: 64 * 1024,
  });
  const result = JSON.parse(stdout);
  if (result.verification !== 'signature_and_closed_content' || result.release_digest !== digest) {
    throw invalid('Host release verification did not confirm the signed content digest');
  }
  return result;
}

async function writeReceipt(path, body) {
  await writeFile(path, `${JSON.stringify(body, null, 2)}\n`, { flag: 'w' });
}

export async function runPipeline(config, root = repository) {
  root = resolve(root);
  const outputRoot = resolve(config.outputRoot);
  await noLinks(outputRoot, true);
  await mkdir(dirname(outputRoot), { recursive: true });
  await mkdir(outputRoot);
  const logPath = join(outputRoot, 'pipeline.log');
  const receiptPath = join(outputRoot, 'pipeline-receipt.json');
  const receipt = { schema_version: 1, product: 'forme', profile: config.profile, target: config.target, release_id: config.releaseId, version: config.version, source_commit: null, source_commit_after: null, dirty_before: null, dirty_after: null, steps: [], artifacts: [], release_artifact_ready: false, native_installation: 'not_performed', product_acceptance: 'not_performed', status: 'running' };
  try {
    const initial = await sourceState(root);
    receipt.source_commit = initial.commit;
    receipt.dirty_before = initial.dirty;
    if (config.profile === 'release' && receipt.dirty_before) throw invalid('Release profile requires a clean Git tree');
    const requireStableSource = async () => {
      if (config.profile === 'release') checkReleaseSource(await sourceState(root), receipt.source_commit);
    };
    receipt.steps.push(await runCommand(config.refreshWeb ? 'build-web' : 'check-web', process.execPath, [join(root, 'tools/build-web.mjs'), ...(config.refreshWeb ? [] : ['--check'])], root, logPath));
    await requireStableSource();
    if (config.profile === 'release') await verifyReleaseCompatibility(config.compatibilityFile, root);
    const rustArgs = ['build', '--release', '--locked', '--workspace', '--bins', '--message-format=json-render-diagnostics', '--target-dir', join(root, 'target')];
    if (config.rustTarget) rustArgs.push('--target', config.rustTarget);
    const artifacts = [];
    receipt.steps.push(await runCommand('build-binaries', 'cargo', rustArgs, root, logPath, (line) => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message?.reason === 'compiler-artifact' && message.target.kind.includes('bin') && message.executable) artifacts.push(message);
    }));
    const binaryDir = cargoBinaryDirectory(artifacts, config.target);
    const bundle = join(outputRoot, 'bundle');
    const record = (id, action) => runAction(id, action, logPath, receipt.steps);
    const inventory = await record('bundle', () => buildBundle({ target: config.target, releaseId: config.releaseId, binaryDir, output: bundle, development: false }, root));
    receipt.artifacts.push({ kind: 'bundle', path: slash(relative(outputRoot, bundle)) });
    await requireStableSource();
    if (config.profile === 'release') {
      const m5Current = join(outputRoot, 'm5-current');
      receipt.steps.push(await runCommand('verify-m5', 'powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'tools/verify-m5.ps1'), '-ReleaseAuditOutput', m5Current], root, logPath));
      await requireStableSource();
      receipt.artifacts.push({ kind: 'm5-current', path: 'm5-current' });
    }
    const native = join(outputRoot, 'native');
    let nativeResult;
    if (config.toolchain) {
      nativeResult = await record('native-package', () => buildNativePackage({ bundle, output: native, toolchain: config.toolchain, version: config.version }));
      if (nativeResult.source_bundle_digest !== inventory.content_digest) throw invalid('Native package used a different bundle');
      receipt.artifacts.push({ kind: 'native-package', path: slash(relative(outputRoot, native)) });
      await requireStableSource();
    }
    if (config.profile === 'release') {
      const signed = join(outputRoot, 'signed-release');
      const signature = await record('signed-release', () => signBundle({ bundle, output: signed, keyFile: config.keyFile, keyId: config.keyId, compatibilityFile: config.compatibilityFile }));
      receipt.artifacts.push({ kind: 'signed-release', path: slash(relative(outputRoot, signed)) });
      await requireStableSource();
      await record('verify-signed-release', () => verifySignedRelease(bundle, inventory, signed, config.trustConfig, signature.release_digest));
      await requireStableSource();
      if (config.target === 'windows-x86_64') {
        const artifact = nativeResult.artifact;
        const installer = join(native, 'artifacts', artifact.path);
        if (await fileDigest(installer, artifact.bytes) !== artifact.sha256) throw invalid('Native installer differs from its build receipt');
        const signedInstaller = join(outputRoot, 'windows', `${installer.split(/[\\/]/).at(-1)}.signed.exe`);
        await mkdir(dirname(signedInstaller), { recursive: true });
        const observation = await record('authenticode', () => signWindowsPackage({ input: installer, output: signedInstaller, certificateThumbprint: config.certificateThumbprint, storeLocation: config.storeLocation ?? 'CurrentUser' }));
        receipt.artifacts.push({ kind: 'authenticode-installer', path: slash(relative(outputRoot, signedInstaller)) });
        if (observation.trust_status !== 'trusted' || observation.source_package.sha256 !== `sha256:${artifact.sha256}`) throw invalid('Authenticode did not confirm the compiled installer');
      }
    }
    const final = await sourceState(root);
    receipt.source_commit_after = final.commit;
    receipt.dirty_after = final.dirty;
    if (config.profile === 'release') checkReleaseSource(final, receipt.source_commit);
    receipt.release_artifact_ready = config.profile === 'release';
    receipt.status = 'pass';
    await writeReceipt(receiptPath, receipt);
    return receipt;
  } catch (error) {
    const final = await sourceState(root).catch(() => null);
    receipt.source_commit_after = final?.commit ?? null;
    receipt.dirty_after = final?.dirty ?? null;
    if (error.step) receipt.steps.push(error.step);
    receipt.release_artifact_ready = false;
    receipt.status = 'fail';
    receipt.error = error instanceof Error ? error.message : 'release pipeline failed';
    await writeReceipt(receiptPath, receipt);
    throw error;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const config = parseArguments(process.argv.slice(2));
    if (config.plan) {
      console.log(JSON.stringify({ schema_version: 1, product: 'forme', profile: config.profile, target: config.target, release_id: config.releaseId, version: config.version, steps: buildPlan(config) }, null, 2));
    } else {
      const receipt = await runPipeline(config);
      console.log(`Release pipeline ${receipt.status}: ${receipt.profile} ${receipt.target}; output ${config.outputRoot}`);
    }
  } catch (error) {
    console.error(`Release pipeline failed: ${error.message}`);
    process.exitCode = 1;
  }
}

