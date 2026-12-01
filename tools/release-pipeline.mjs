#!/usr/bin/env node
// Reproducible release workflow for the reviewed product packaging stages.
// This orchestrator never installs a package, publishes an artifact, or copies
// a private key into the output directory.
import { createHash } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { lstat, mkdir, readdir, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildBundle, targets } from './build-product-bundle.mjs';
import { buildNativePackage } from './build-native-package.mjs';
import { signBundle } from './sign-product-release.mjs';
import { signWindowsPackage } from './sign-windows-package.mjs';

const repository = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pipelineTargets = new Set(Object.keys(targets));
const profiles = new Set(['fast', 'release']);
const stores = new Set(['CurrentUser', 'LocalMachine']);
const secretEnvironmentKeys = new Set([
  'FORME_RELEASE_PRIVATE_KEY',
  'FORME_CERTIFICATE_PFX_BASE64',
  'FORME_CERTIFICATE_PFX_PASSWORD',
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
    ['--store-location', 'storeLocation'],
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
  for (const key of ['toolchain', 'keyFile', 'compatibilityFile']) if (values[key]) values[key] = absolute(values[key], key);
  if (values.storeLocation && !stores.has(values.storeLocation)) throw invalid('Store location must be CurrentUser or LocalMachine');
  if (values.certificateThumbprint && !/^[0-9A-Fa-f]{40}$/.test(values.certificateThumbprint.replace(/[ -]/g, ''))) throw invalid('Certificate thumbprint must be exactly 40 hexadecimal characters');
  if (values.profile === 'release') {
    if (values.allowDirty) throw invalid('Release profile cannot allow a dirty tree');
    if (values.target !== 'windows-x86_64') throw invalid('Release profile currently supports windows-x86_64');
    if (values.refreshWeb) throw invalid('Release profile requires committed Web assets and cannot refresh them');
    if (!values.toolchain || !values.keyFile || !values.keyId || !values.compatibilityFile) throw invalid('Release profile requires toolchain, key file, key id and compatibility file');
    if (values.target === 'windows-x86_64' && !values.certificateThumbprint) throw invalid('Windows release profile requires a certificate thumbprint');
  }
  if (values.target !== 'windows-x86_64' && values.certificateThumbprint) throw invalid('Certificate thumbprint is only valid for Windows');
  return values;
}

export function buildPlan(config) {
  const steps = [config.refreshWeb ? 'build-web' : 'check-web', 'build-binaries', 'bundle'];
  if (config.profile === 'release') steps.push('verify-m5', 'native-package', 'signed-release', ...(config.target === 'windows-x86_64' ? ['authenticode'] : []));
  return steps;
}

export function cleanEnvironment() {
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_CONFIG_') && !secretEnvironmentKeys.has(key)));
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

async function gitOutput(args) {
  return new Promise((resolveOutput, reject) => {
    const child = spawn('git', args, { cwd: repository, env: cleanEnvironment(), shell: false, windowsHide: true });
    const output = [], error = [];
    child.stdout.on('data', (chunk) => output.push(chunk));
    child.stderr.on('data', (chunk) => error.push(chunk));
    child.once('error', reject);
    child.once('close', (code) => code === 0 ? resolveOutput(Buffer.concat(output).toString('utf8').trim()) : reject(invalid(Buffer.concat(error).toString('utf8').trim() || 'Git command failed')));
  });
}

async function runCommand(id, program, args, logPath) {
  const started = Date.now();
  const hash = createHash('sha256');
  const log = createWriteStream(logPath, { flags: 'a' });
  const result = await new Promise((resolveResult, reject) => {
    const child = spawn(program, args, { cwd: repository, env: cleanEnvironment(), shell: false, windowsHide: true });
    let bytes = 0;
    const write = (chunk) => { bytes += chunk.length; hash.update(chunk); log.write(chunk); };
    child.stdout.on('data', write); child.stderr.on('data', write);
    child.once('error', reject);
    child.once('close', (code) => resolveResult({ code, bytes }));
  });
  await new Promise((resolveClose) => log.end(resolveClose));
  const step = { id, status: result.code === 0 ? 'pass' : 'fail', duration_ms: Date.now() - started, output_bytes: result.bytes, output_sha256: `sha256:${hash.digest('hex')}` };
  if (result.code !== 0) throw Object.assign(invalid(`${id} failed with exit code ${result.code}`), { step });
  return step;
}

async function runAction(id, action, logPath) {
  const started = Date.now();
  try {
    const value = await action();
    const bytes = Buffer.from(JSON.stringify(value));
    await writeFile(logPath, `${bytes.toString('utf8')}\n`, { flag: 'a' });
    return { id, status: 'pass', duration_ms: Date.now() - started, output_bytes: bytes.length, output_sha256: `sha256:${sha(bytes)}` };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'pipeline action failed';
    await writeFile(logPath, `${message}\n`, { flag: 'a' });
    throw Object.assign(invalid(`${id} failed: ${message}`), { step: { id, status: 'fail', duration_ms: Date.now() - started } });
  }
}

async function singleArtifact(directory, suffix) {
  const files = (await readdir(directory, { withFileTypes: true })).filter((entry) => entry.isFile() && entry.name.endsWith(suffix)).map((entry) => join(directory, entry.name));
  if (files.length !== 1) throw invalid(`Expected one ${suffix} artifact`);
  return files[0];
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
    receipt.source_commit = await gitOutput(['rev-parse', 'HEAD']);
    receipt.dirty_before = (await gitOutput(['status', '--porcelain=v1'])) !== '';
    if (config.profile === 'release' && receipt.dirty_before) throw invalid('Release profile requires a clean Git tree');
    receipt.steps.push(await runCommand(config.refreshWeb ? 'build-web' : 'check-web', process.execPath, [join(root, 'tools/build-web.mjs'), ...(config.refreshWeb ? [] : ['--check'])], logPath));
    if (config.profile === 'release' && (await gitOutput(['status', '--porcelain=v1'])) !== '') throw invalid('Web build changed tracked files; commit generated assets before a release');
    const rustArgs = ['build', '--release', '--locked', '--workspace', '--bins'];
    if (config.rustTarget) rustArgs.push('--target', config.rustTarget);
    receipt.steps.push(await runCommand('build-binaries', 'cargo', rustArgs, logPath));
    const binaryDir = resolve(config.binaryDir ?? join(root, 'target', ...(config.rustTarget ? [config.rustTarget] : []), 'release'));
    const bundle = join(outputRoot, 'bundle');
    receipt.steps.push(await runAction('bundle', () => buildBundle({ target: config.target, releaseId: config.releaseId, binaryDir, output: bundle, development: false }, root), logPath));
    receipt.artifacts.push({ kind: 'bundle', path: slash(relative(outputRoot, bundle)) });
    if (config.profile === 'release') {
      receipt.steps.push(await runCommand('verify-m5', 'powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(root, 'tools/verify-m5.ps1')], logPath));
      const native = join(outputRoot, 'native');
      receipt.steps.push(await runAction('native-package', () => buildNativePackage({ bundle, output: native, toolchain: config.toolchain, version: config.version }), logPath));
      receipt.artifacts.push({ kind: 'native-package', path: slash(relative(outputRoot, native)) });
      const signed = join(outputRoot, 'signed-release');
      receipt.steps.push(await runAction('signed-release', () => signBundle({ bundle, output: signed, keyFile: config.keyFile, keyId: config.keyId, compatibilityFile: config.compatibilityFile }), logPath));
      receipt.artifacts.push({ kind: 'signed-release', path: slash(relative(outputRoot, signed)) });
      if (config.target === 'windows-x86_64') {
        const installer = await singleArtifact(join(native, 'artifacts'), '.exe');
        const signedInstaller = join(outputRoot, 'windows', `${installer.split(/[\\/]/).at(-1)}.signed.exe`);
        await mkdir(dirname(signedInstaller), { recursive: true });
        const observation = await runAction('authenticode', () => signWindowsPackage({ input: installer, output: signedInstaller, certificateThumbprint: config.certificateThumbprint, storeLocation: config.storeLocation ?? 'CurrentUser' }), logPath);
        receipt.steps.push(observation);
        receipt.artifacts.push({ kind: 'authenticode-installer', path: slash(relative(outputRoot, signedInstaller)) });
        receipt.release_artifact_ready = true;
      }
    }
    receipt.source_commit_after = await gitOutput(['rev-parse', 'HEAD']);
    receipt.dirty_after = (await gitOutput(['status', '--porcelain=v1'])) !== '';
    receipt.status = 'pass';
    await writeReceipt(receiptPath, receipt);
    return receipt;
  } catch (error) {
    receipt.source_commit_after = await gitOutput(['rev-parse', 'HEAD']).catch(() => null);
    receipt.dirty_after = (await gitOutput(['status', '--porcelain=v1']).catch(() => '')) !== '';
    if (error.step) receipt.steps.push(error.step);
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

