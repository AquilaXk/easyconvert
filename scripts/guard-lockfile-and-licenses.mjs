#!/usr/bin/env node
/**
 * Audits lockfile supply-chain integrity, dev dependency licences, Python hash pins,
 * Cargo lockfile checksums, Dockerfile base image digests, and SDK manifest pins.
 *
 *   node scripts/guard-lockfile-and-licenses.mjs [--root <dir>]
 *
 * Exit codes: 0 ok, 1 policy failure, 2 malformed input.
 */
import node_fs from 'node:fs';
import node_path from 'node:path';
import node_url from 'node:url';
import {
  EXCEPTION_KEY_PATTERN,
  MAX_ALLOWED_LICENSES,
  MAX_ALLOWLIST_BYTES,
  MAX_EXCEPTIONS,
  MAX_LOCKFILE_BYTES,
  MAX_PACKAGES,
  NODE_MODULES_SEGMENT,
  PACKAGE_NAME_PATTERN,
  SUPPORTED_LOCKFILE_VERSION,
  SpdxError,
  compareCodeUnits,
  evaluateSpdx,
  readBoundedJson,
} from './lib/spdx-policy.mjs';

const EXIT_OK = 0;
const EXIT_POLICY_FAILURE = 1;
const EXIT_MALFORMED_INPUT = 2;

const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;
const MAX_TEXT_FILE_BYTES = 4 * 1024 * 1024;
const ALLOWED_NPM_HOST = 'registry.npmjs.org';
const ALLOWED_CARGO_REGISTRY = 'registry+https://github.com/rust-lang/crates.io-index';

const SHA512_INTEGRITY_PATTERN = /^sha512-[A-Za-z0-9+/]+={0,2}$/;
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;
const IMAGE_DIGEST_PATTERN = /@sha256:[0-9a-f]{64}$/;
const EXACT_SEMVER_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const FORBIDDEN_ALLOWLIST_PATTERN = /(?:^|[-/])(?:A?GPL|SSPL|BUSL|EUPL|CPAL|Commons-Clause)/i;
const PYTHON_REQ_PIN_PATTERN = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[A-Za-z0-9._,-]+\])?==([^\s;\\]+)/;
const PYTHON_HASH_PATTERN = /--hash=sha256:([0-9a-f]{64})/g;
const PYTHON_FORBIDDEN_DIRECTIVE = /(?:^|\s)(?:-e\s|--editable\b|--index-url\b|--extra-index-url\b|--find-links\b|https?:\/\/|git\+|file:|@\s*https?:)/i;

const PYTHON_REQUIREMENT_FILES = [
  'sdk/python/generator-requirements.txt',
  'docker/sharp-libvips/requirements.txt',
];
const CARGO_LOCK_FILES = [
  'scripts/vtracer-pixels/Cargo.lock',
  'scripts/quantizr-pixels/Cargo.lock',
];
const DOCKERFILES = ['Dockerfile.web', 'Dockerfile.worker'];

class GuardInputError extends Error {
  constructor(message) {
    super(message);
    this.name = 'GuardInputError';
  }
}

function parseArgs(argv) {
  const defaultRoot = node_path.resolve(node_path.dirname(node_url.fileURLToPath(import.meta.url)), '..');
  let root = defaultRoot;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg !== '--root') throw new GuardInputError(`unknown argument "${arg}"`);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith('--')) throw new GuardInputError('--root requires a directory path');
    root = node_path.resolve(next);
    i += 1;
  }
  return { root };
}

function readBoundedText(file, label) {
  let size;
  try {
    size = node_fs.statSync(file).size;
  } catch (err) {
    throw new GuardInputError(`cannot read ${label} ${file}: ${err.message}`);
  }
  if (size > MAX_TEXT_FILE_BYTES) throw new GuardInputError(`${label} exceeds ${MAX_TEXT_FILE_BYTES} bytes`);
  return node_fs.readFileSync(file, 'utf8');
}

function parseExceptionMap(rawMap, label) {
  if (rawMap === undefined) return new Map();
  if (rawMap === null || typeof rawMap !== 'object' || Array.isArray(rawMap)) {
    throw new GuardInputError(`"${label}" must be an object keyed by name@version`);
  }
  const keys = Object.keys(rawMap);
  if (keys.length > MAX_EXCEPTIONS) throw new GuardInputError(`"${label}" has too many entries`);
  const parsed = new Map();
  for (const key of keys) {
    const val = rawMap[key];
    if (!EXCEPTION_KEY_PATTERN.test(key)) throw new GuardInputError(`${label} key "${key}" must be exact name@version`);
    if (val === null || typeof val !== 'object' || typeof val.reason !== 'string' || val.reason.trim() === '') {
      throw new GuardInputError(`${label} "${key}" needs a non-empty reason`);
    }
    if (typeof val.license !== 'string' || val.license.trim() === '') {
      throw new GuardInputError(`${label} "${key}" needs a non-empty license`);
    }
    parsed.set(key, { license: val.license.trim(), reason: val.reason.trim() });
  }
  return parsed;
}

function readAllowlistPolicy(root, failures) {
  const allowPath = node_path.join(root, 'licenses.allow.json');
  const raw = readBoundedJson(allowPath, MAX_ALLOWLIST_BYTES, GuardInputError, 'allowlist');
  if (raw === null || typeof raw !== 'object' || !Array.isArray(raw.allowed)) {
    throw new GuardInputError('allowlist needs an "allowed" array');
  }
  const devAllowedList = raw.devAllowed ?? [];
  if (!Array.isArray(devAllowedList)) throw new GuardInputError('"devAllowed" must be an array');
  if (raw.allowed.length + devAllowedList.length > MAX_ALLOWED_LICENSES) {
    throw new GuardInputError('allowlist has too many licences');
  }

  const devAllowed = new Set();
  for (const lic of [...raw.allowed, ...devAllowedList]) {
    if (typeof lic !== 'string' || lic.trim() === '') throw new GuardInputError('allowlist licences must be non-empty strings');
    if (FORBIDDEN_ALLOWLIST_PATTERN.test(lic) && !lic.startsWith('LGPL')) {
      failures.push(`licenses.allow.json permits forbidden copyleft licence "${lic}"`);
    }
    devAllowed.add(lic.trim());
  }
  const devExceptions = parseExceptionMap(raw.devExceptions, 'devExceptions');
  return { devAllowed, devExceptions };
}

function compareDependencyMaps(section, pkgMap, lockMap, failures) {
  const pkgEntries = Object.entries(pkgMap ?? {}).sort(([a], [b]) => compareCodeUnits(a, b));
  const lockObj = lockMap ?? {};
  for (const [name, spec] of pkgEntries) {
    if (lockObj[name] !== spec) {
      failures.push(`package-lock.json root ${section}.${name} (${String(lockObj[name])}) differs from package.json (${String(spec)})`);
    }
  }
  for (const name of Object.keys(lockObj).sort(compareCodeUnits)) {
    if (!(name in (pkgMap ?? {}))) {
      failures.push(`package-lock.json root ${section}.${name} is missing from package.json`);
    }
  }
}

function checkResolvedUrl(key, resolved, failures) {
  if (typeof resolved !== 'string' || resolved.trim() === '') {
    failures.push(`package-lock.json "${key}": missing resolved URL`);
    return;
  }
  let parsed;
  try {
    parsed = new URL(resolved);
  } catch {
    failures.push(`package-lock.json "${key}": invalid resolved URL "${resolved}"`);
    return;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== ALLOWED_NPM_HOST || parsed.username !== '' || parsed.password !== '') {
    failures.push(`package-lock.json "${key}": resolved URL must use https://${ALLOWED_NPM_HOST}/ without credentials`);
  }
}

function checkDevLicense(devPkg, allowlist, failures) {
  const exception = allowlist.devExceptions.get(devPkg.id);
  if (exception !== undefined) {
    if (devPkg.license !== null && devPkg.license !== exception.license) {
      failures.push(`dev dependency ${devPkg.id}: devException names "${exception.license}" but lockfile says "${devPkg.license}"`);
    }
    return;
  }
  if (devPkg.license === null) {
    failures.push(`dev dependency ${devPkg.id}: missing licence in lockfile and no devException in licenses.allow.json`);
    return;
  }
  try {
    if (!evaluateSpdx(devPkg.license, allowlist.devAllowed)) {
      failures.push(`dev dependency ${devPkg.id}: licence "${devPkg.license}" is not allowed`);
    }
  } catch (err) {
    if (!(err instanceof SpdxError)) throw err;
    failures.push(`dev dependency ${devPkg.id}: unparseable licence "${devPkg.license}" (${err.message})`);
  }
}

function checkNpmLockfile(root, allowlist, failures) {
  const rootPkg = readBoundedJson(node_path.join(root, 'package.json'), MAX_MANIFEST_BYTES, GuardInputError, 'package.json');
  const lock = readBoundedJson(node_path.join(root, 'package-lock.json'), MAX_LOCKFILE_BYTES, GuardInputError, 'package-lock.json');

  if (lock === null || typeof lock !== 'object' || lock.lockfileVersion !== SUPPORTED_LOCKFILE_VERSION) {
    throw new GuardInputError(`only lockfileVersion ${SUPPORTED_LOCKFILE_VERSION} is supported`);
  }
  if (lock.packages === null || typeof lock.packages !== 'object' || Array.isArray(lock.packages)) {
    throw new GuardInputError('package-lock.json has no "packages" object');
  }
  const entries = Object.entries(lock.packages);
  if (entries.length > MAX_PACKAGES) throw new GuardInputError(`package-lock.json exceeds ${MAX_PACKAGES} packages`);

  const lockRoot = lock.packages[''];
  if (lockRoot === null || typeof lockRoot !== 'object') {
    throw new GuardInputError('package-lock.json is missing root entry ""');
  }
  compareDependencyMaps('dependencies', rootPkg.dependencies, lockRoot.dependencies, failures);
  compareDependencyMaps('devDependencies', rootPkg.devDependencies, lockRoot.devDependencies, failures);

  const devPackages = new Map();
  let auditedCount = 0;

  for (const [key, entry] of entries) {
    if (key === '') continue;
    if (entry === null || typeof entry !== 'object') throw new GuardInputError(`lockfile entry "${key}" is not an object`);
    if (entry.link === true) continue;
    if (!key.startsWith(NODE_MODULES_SEGMENT)) {
      failures.push(`package-lock.json "${key}": entry outside node_modules/ is not allowed`);
      continue;
    }
    const name = key.slice(key.lastIndexOf(NODE_MODULES_SEGMENT) + NODE_MODULES_SEGMENT.length);
    if (!PACKAGE_NAME_PATTERN.test(name) || typeof entry.version !== 'string' || entry.version === '') {
      throw new GuardInputError(`lockfile entry "${key}" has invalid name or version`);
    }
    auditedCount += 1;
    checkResolvedUrl(key, entry.resolved, failures);
    if (typeof entry.integrity !== 'string' || !SHA512_INTEGRITY_PATTERN.test(entry.integrity)) {
      failures.push(`package-lock.json "${key}": missing or non-sha512 integrity digest`);
    }
    if (entry.dev === true) {
      const id = `${name}@${entry.version}`;
      const license = typeof entry.license === 'string' && entry.license.trim() !== '' ? entry.license.trim() : null;
      if (!devPackages.has(id)) devPackages.set(id, { id, license });
    }
  }

  for (const devPkg of [...devPackages.values()].sort((a, b) => compareCodeUnits(a.id, b.id))) {
    checkDevLicense(devPkg, allowlist, failures);
  }
  for (const key of [...allowlist.devExceptions.keys()].sort(compareCodeUnits)) {
    if (!devPackages.has(key)) {
      failures.push(`stale devException ${key}: no such dev dependency in package-lock.json`);
    }
  }
  return { rootPkg, lock, auditedCount, devCount: devPackages.size };
}

function joinLogicalLines(text) {
  const logical = [];
  let current = '';
  for (const rawLine of text.replace(/\r\n?/g, '\n').split('\n')) {
    const trimmed = rawLine.trim();
    if (trimmed === '' || trimmed.startsWith('#')) {
      if (current !== '') {
        logical.push(current.trim());
        current = '';
      }
      continue;
    }
    if (trimmed.endsWith('\\')) {
      current += `${trimmed.slice(0, -1)} `;
    } else {
      current += trimmed;
      logical.push(current.trim());
      current = '';
    }
  }
  if (current.trim() !== '') logical.push(current.trim());
  return logical;
}

function checkPythonRequirements(root, failures) {
  let pinnedTotal = 0;
  for (const relPath of PYTHON_REQUIREMENT_FILES) {
    const text = readBoundedText(node_path.join(root, relPath), relPath);
    const lines = joinLogicalLines(text);
    if (lines.length === 0) {
      failures.push(`${relPath}: contains no pinned Python requirements`);
      continue;
    }
    for (const entry of lines) {
      if (PYTHON_FORBIDDEN_DIRECTIVE.test(entry)) {
        failures.push(`${relPath}: forbidden URL, editable install, or index override in "${entry.slice(0, 80)}"`);
        continue;
      }
      const pinMatch = PYTHON_REQ_PIN_PATTERN.exec(entry);
      if (pinMatch === null) {
        failures.push(`${relPath}: requirement must use exact == pin: "${entry.slice(0, 80)}"`);
        continue;
      }
      const hashes = [...entry.matchAll(PYTHON_HASH_PATTERN)];
      if (hashes.length === 0) {
        failures.push(`${relPath}: ${pinMatch[1]}==${pinMatch[2]} is missing --hash=sha256:<64-hex>`);
        continue;
      }
      pinnedTotal += 1;
    }
  }
  return pinnedTotal;
}

function checkCargoLockfiles(root, failures) {
  let externalCrates = 0;
  for (const relPath of CARGO_LOCK_FILES) {
    const text = readBoundedText(node_path.join(root, relPath), relPath);
    const blocks = text.replace(/\r\n?/g, '\n').split(/^\[\[package\]\]\s*$/m).slice(1);
    if (blocks.length === 0) {
      failures.push(`${relPath}: contains no [[package]] entries`);
      continue;
    }
    for (const block of blocks) {
      const name = /^name = "([^"]+)"/m.exec(block)?.[1] ?? '(unknown)';
      const version = /^version = "([^"]+)"/m.exec(block)?.[1] ?? '(unknown)';
      const source = /^source = "([^"]+)"/m.exec(block)?.[1];
      if (source === undefined) continue;
      externalCrates += 1;
      if (source !== ALLOWED_CARGO_REGISTRY) {
        failures.push(`${relPath}: ${name}@${version} uses disallowed source "${source}"`);
      }
      const checksum = /^checksum = "([^"]+)"/m.exec(block)?.[1];
      if (checksum === undefined || !SHA256_HEX_PATTERN.test(checksum)) {
        failures.push(`${relPath}: ${name}@${version} is missing a 64-hex SHA-256 checksum`);
      }
    }
  }
  return externalCrates;
}

function checkDockerfilePins(root, failures) {
  let checkedImages = 0;
  for (const relPath of DOCKERFILES) {
    const lines = readBoundedText(node_path.join(root, relPath), relPath).replace(/\r\n?/g, '\n').split('\n');
    const declaredStages = new Set();
    const pinnedArgs = new Set();

    for (let idx = 0; idx < lines.length; idx += 1) {
      const line = lines[idx].trim();
      const argMatch = /^ARG\s+([A-Z0-9_]*IMAGE)=(.+)$/.exec(line);
      if (argMatch !== null) {
        const [, argName, argValRaw] = argMatch;
        const argVal = argValRaw.trim();
        const refMatch = /^\$\{([A-Z0-9_]+)\}$/.exec(argVal);
        if (refMatch !== null && pinnedArgs.has(refMatch[1])) {
          pinnedArgs.add(argName);
          continue;
        }
        checkedImages += 1;
        if (!IMAGE_DIGEST_PATTERN.test(argVal)) {
          failures.push(`${relPath}:${idx + 1}: ARG ${argName} must pin an @sha256:<64-hex> digest`);
        } else {
          pinnedArgs.add(argName);
        }
        continue;
      }

      const fromMatch = /^FROM\s+(?:--platform=\S+\s+)?(\S+)(?:\s+AS\s+(\S+))?/i.exec(line);
      if (fromMatch === null) continue;
      const [, imageRef, stageName] = fromMatch;
      if (stageName !== undefined) declaredStages.add(stageName.toLowerCase());
      if (imageRef.toLowerCase() === 'scratch' || declaredStages.has(imageRef.toLowerCase())) continue;
      const argRef = /^\$\{([A-Z0-9_]+)\}$/.exec(imageRef);
      if (argRef !== null) {
        if (!pinnedArgs.has(argRef[1])) {
          failures.push(`${relPath}:${idx + 1}: FROM ${imageRef} references unpinned ARG ${argRef[1]}`);
        }
        continue;
      }
      checkedImages += 1;
      if (!IMAGE_DIGEST_PATTERN.test(imageRef)) {
        failures.push(`${relPath}:${idx + 1}: FROM ${imageRef} must pin an @sha256:<64-hex> digest`);
      }
    }
  }
  return checkedImages;
}

function checkSdkManifests(root, lock, failures) {
  const tsPath = node_path.join(root, 'sdk/typescript/package.json');
  const tsPkg = readBoundedJson(tsPath, MAX_MANIFEST_BYTES, GuardInputError, 'sdk/typescript/package.json');
  if (tsPkg.license !== 'Apache-2.0') {
    failures.push(`sdk/typescript/package.json: license must be "Apache-2.0", found "${String(tsPkg.license)}"`);
  }
  const deps = tsPkg.dependencies ?? {};
  if (deps === null || typeof deps !== 'object' || Array.isArray(deps)) {
    throw new GuardInputError('sdk/typescript/package.json "dependencies" must be an object');
  }
  for (const [name, version] of Object.entries(deps).sort(([a], [b]) => compareCodeUnits(a, b))) {
    if (typeof version !== 'string' || !EXACT_SEMVER_PATTERN.test(version)) {
      failures.push(`sdk/typescript/package.json: dependency ${name} must use an exact semver pin, found "${String(version)}"`);
      continue;
    }
    const lockEntry = lock.packages[`${NODE_MODULES_SEGMENT}${name}`];
    if (!lockEntry || lockEntry.version !== version) {
      failures.push(`sdk/typescript/package.json: ${name}@${version} does not match package-lock.json (${String(lockEntry?.version)})`);
    }
  }

  const pyText = readBoundedText(node_path.join(root, 'sdk/python/pyproject.toml'), 'sdk/python/pyproject.toml');
  if (!pyText.includes('License :: OSI Approved :: Apache Software License')) {
    failures.push('sdk/python/pyproject.toml: missing Apache Software License classifier');
  }
  if (!/^requires-python\s*=\s*"[^"]+"/m.test(pyText)) {
    failures.push('sdk/python/pyproject.toml: missing requires-python pin');
  }
}

function run(argv) {
  const { root } = parseArgs(argv);
  const failures = [];
  const allowlist = readAllowlistPolicy(root, failures);
  const { lock, auditedCount, devCount } = checkNpmLockfile(root, allowlist, failures);
  const pythonPins = checkPythonRequirements(root, failures);
  const cargoCrates = checkCargoLockfiles(root, failures);
  const dockerImages = checkDockerfilePins(root, failures);
  checkSdkManifests(root, lock, failures);

  if (failures.length > 0) {
    const sorted = failures.sort(compareCodeUnits);
    console.error(`Lockfile and licence guard failed (${sorted.length}):`);
    for (const item of sorted) console.error(`  - ${item}`);
    return EXIT_POLICY_FAILURE;
  }

  console.log(
    `Lockfile and licence guard passed: ${auditedCount} npm entries (${devCount} dev), ` +
      `${pythonPins} Python hash pins, ${cargoCrates} Cargo crates, ${dockerImages} Dockerfile image digests.`
  );
  return EXIT_OK;
}

try {
  process.exitCode = run(process.argv.slice(2));
} catch (err) {
  if (!(err instanceof GuardInputError)) throw err;
  console.error(`${err.name}: ${err.message}`);
  process.exitCode = EXIT_MALFORMED_INPUT;
}
