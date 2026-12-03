import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * The worker and web packages of the container registry are private (docs/policy-decisions.md, entry 389), because the programs in them
 * are only run as a service and never handed out. Nothing may then read, inspect or tag an image anonymously, and no registry credential
 * may be kept: every consumer logs in with the token of its own run, with the right to read or write packages, before its first use.
 */

const ROOT = path.resolve(__dirname, '..');
const read = (file: string) => fs.readFileSync(path.join(ROOT, file), 'utf-8');

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  if?: string;
  env?: Record<string, string>;
  with?: Record<string, string | boolean>;
}
interface Job {
  permissions?: Record<string, string>;
  steps?: Step[];
}

const WORKFLOW_DIR = path.join(ROOT, '.github', 'workflows');
const workflows = fs.readdirSync(WORKFLOW_DIR).filter((file) => /\.ya?ml$/.test(file)).sort();

/** A step that needs the registry: it pulls, inspects or tags an image, pushes one, or runs the script that pulls them. */
const USES_REGISTRY = /docker pull|imagetools (create|inspect)|docker push|ci-commit-gate\.sh|deploy\.sh (deploy|rollback)|type=registry/;
const isLogin = (step: Step) => step.uses?.startsWith('docker/login-action@') === true;
const isSudoTokenStage = (step: Step) =>
  step.env?.GHCR_TOKEN === '${{ secrets.GITHUB_TOKEN }}' && /\bGHCR_TOKEN_FILE=/.test(step.run ?? '');
const isRegistrySecretStep = (step: Step) =>
  isLogin(step) ||
  Object.keys(step.env ?? {}).some((key) => /GHCR_TOKEN|REGISTRY_TOKEN|DOCKER_PASSWORD/i.test(key)) ||
  /\bGHCR_TOKEN_FILE\b|\bdocker\s+login\b/.test(step.run ?? '');

function jobsOf(file: string): Array<[string, Job]> {
  const parsed = parse(read(path.join('.github', 'workflows', file))) as { jobs: Record<string, Job> };
  return Object.entries(parsed.jobs);
}

function needsRegistry(step: Step): boolean {
  return isLogin(step) === false && (USES_REGISTRY.test(step.run ?? '') || USES_REGISTRY.test(Object.entries(step.with ?? {}).map(([key, value]) => `${key}: ${String(value)}`).join('\n')) || /build-push-action@/.test(step.uses ?? ''));
}

function shellFunction(script: string, name: string): string {
  const start = script.indexOf(`${name}() {`);
  expect(start, `shell function ${name}`).toBeGreaterThanOrEqual(0);
  const end = script.indexOf('\n}\n', start);
  expect(end, `end of shell function ${name}`).toBeGreaterThan(start);
  return script.slice(start, end + 2);
}

function assertSudoDeployRegistryAuth(steps: Step[], first: number, permissions?: Record<string, string>): void {
  expect(steps.some(isLogin)).toBe(false);
  const stageIndex = steps.findIndex(isSudoTokenStage);
  expect(stageIndex, 'a GHCR_TOKEN_FILE staging step').toBeGreaterThanOrEqual(0);
  expect(stageIndex).toBeLessThan(first);
  const stageStep = steps[stageIndex];
  const stageRun = stageStep.run ?? '';
  expect(stageStep.if).toBe("inputs.action == 'deploy'");
  expect(stageStep.env).toEqual({ GHCR_TOKEN: '${{ secrets.GITHUB_TOKEN }}' });
  expect(stageRun).toContain('umask 077');
  expect(stageRun).toContain('rm -f -- "$temp_dir/ghcr.token"');
  expect(stageRun.indexOf('umask 077')).toBeLessThan(stageRun.indexOf('> "$temp_dir/ghcr.token"'));
  expect(stageRun).toContain('GHCR_TOKEN_FILE=$temp_dir/ghcr.token');
  const deployStep = steps[first];
  expect(deployStep.run).toBe('exec sudo -n /opt/easyconvert/bin/deploy.sh deploy "$IMAGE_REF"');
  expect(deployStep.env?.GHCR_USERNAME).toBe('${{ github.actor }}');
  expect(deployStep.env?.DOCKER_CONFIG).toBeUndefined();
  expect(permissions?.packages).toBe('read');
}

describe('the private worker and web packages', () => {
  const consumers = workflows.flatMap((file) => jobsOf(file).filter(([, job]) => (job.steps ?? []).some(needsRegistry)).map(([name, job]) => ({ where: `${file} ${name}`, job })));

  it('finds the jobs that use the registry: the image build, the promotion, the deploy gate, the deploy and the two jobs that read the layer cache or the image', () => {
    expect(consumers.map((consumer) => consumer.where)).toEqual(expect.arrayContaining([
      'ci.yml container',
      'deploy-oci.yml build',
      'deploy-oci.yml promote',
      'deploy-oci.yml gate',
      'deploy-oci.yml deploy',
      'nightly.yml bench-parity-office-image',
    ]));
  });

  for (const consumer of consumers) {
    it(`${consumer.where} logs in to ghcr.io with the token of the run before its first use of the registry, and asks for the packages scope`, () => {
      const steps = consumer.job.steps ?? [];
      const first = steps.findIndex(needsRegistry);
      expect(first, 'a registry-using step').toBeGreaterThanOrEqual(0);
      expect(['read', 'write']).toContain(consumer.job.permissions?.packages);
      if (consumer.where === 'deploy-oci.yml deploy') {
        assertSudoDeployRegistryAuth(steps, first, consumer.job.permissions);
        return;
      }
      const login = steps.findIndex(isLogin);
      expect(login, 'a login step').toBeGreaterThanOrEqual(0);
      expect(login).toBeLessThan(first);
      expect(steps[login].with).toMatchObject({ registry: 'ghcr.io', username: '${{ github.actor }}', password: '${{ secrets.GITHUB_TOKEN }}' });
    });
  }

  it('keeps no registry credential: the only secret any workflow gives to a login is the workflow token', () => {
    for (const file of workflows) {
      for (const [name, job] of jobsOf(file)) {
        for (const step of (job.steps ?? []).filter(isRegistrySecretStep)) {
          const serialized = JSON.stringify({ with: step.with, env: step.env, run: step.run });
          expect(serialized, `${file} ${name}`).not.toMatch(/secrets\.(?!GITHUB_TOKEN\b)/);
          if (isLogin(step)) {
            expect(step.with?.registry, `${file} ${name}`).toBe('ghcr.io');
          }
        }
      }
    }
  });

  it('removes the ephemeral GHCR token file and root-owned DOCKER_CONFIG login when the deploy job ends', () => {
    const deploySteps = jobsOf('deploy-oci.yml').find(([name]) => name === 'deploy')?.[1].steps ?? [];
    expect(deploySteps.some(isLogin)).toBe(false);
    const lastSudoIndex = deploySteps.findLastIndex((step) => /\bsudo -n \/opt\/easyconvert\/bin\/deploy\.sh\b/.test(step.run ?? ''));
    const cleanupIndex = deploySteps.findIndex((step, index) => index > lastSudoIndex && step.if === 'always()' && (step.run ?? '').includes('ghcr.token'));
    expect(lastSudoIndex).toBeGreaterThanOrEqual(0);
    expect(cleanupIndex).toBeGreaterThan(lastSudoIndex);
    const cleanupRun = deploySteps[cleanupIndex].run ?? '';
    expect(cleanupRun).toMatch(/\brm -f\b/);
    expect(cleanupRun).toContain('"$temp_dir/ghcr.token"');
    expect(cleanupRun).toContain('"$RUNNER_TEMP/ghcr.token"');

    const deployScript = read('deploy/oci/deploy.sh');
    expect(deployScript).toMatch(/^GHCR_REGISTRY='ghcr\.io'$/m);
    expect(shellFunction(deployScript, 'verify_sudo_bin_ownership')).toContain('unset DOCKER_CONFIG');

    const loginBegin = shellFunction(deployScript, 'ghcr_login_begin');
    expect(loginBegin).toContain('verify_caller_file "$token_file" "GHCR_TOKEN_FILE" 1');
    expect(loginBegin).toContain('DOCKER_CFG_DIR="$(umask 077 && mktemp -d)"');
    expect(loginBegin).toContain('DOCKER_CONFIG="$DOCKER_CFG_DIR" docker login "$GHCR_REGISTRY" --username "$ghcr_user" --password-stdin');

    const loginEnd = shellFunction(deployScript, 'ghcr_login_end');
    expect(loginEnd).toContain('DOCKER_CONFIG="$DOCKER_CFG_DIR" docker logout "$GHCR_REGISTRY"');
    expect(loginEnd).toContain('rm -rf -- "$DOCKER_CFG_DIR"');

    expect(shellFunction(deployScript, 'cleanup_exit')).toContain('[ -z "$DOCKER_CFG_DIR" ] || rm -rf -- "$DOCKER_CFG_DIR"');
    expect(deployScript).toMatch(/^trap cleanup_exit EXIT$/m);
    expect(deployScript).toMatch(/^trap cancelled_early INT TERM$/m);

    const deployFn = shellFunction(deployScript, 'deploy');
    const beginIdx = deployFn.indexOf('ghcr_login_begin');
    const workerPinIdx = deployFn.indexOf('pin "$WORKER_REPO" "$ref"');
    const webPinIdx = deployFn.indexOf('pin "$WEB_REPO" "$ref"');
    const endIdx = deployFn.indexOf('ghcr_login_end');
    expect(beginIdx).toBeGreaterThan(0);
    expect(workerPinIdx).toBeGreaterThan(beginIdx);
    expect(webPinIdx).toBeGreaterThan(workerPinIdx);
    expect(endIdx).toBeGreaterThan(webPinIdx);

    const sudoers = read('deploy/oci/easyconvert-deploy.sudoers');
    expect(sudoers).toContain('always_set_home');
    expect(sudoers).not.toMatch(/env_keep=.*DOCKER_CONFIG/);
  });

  it('says in the docs that the images are private and run as a service, and no longer calls them public', () => {
    const deploy = read('docs/deploy-oci.md');
    expect(deploy).toMatch(/Container images \| GHCR, private packages/);
    expect(deploy).not.toMatch(/GHCR, public repository/);
    const licensing = read('docs/licensing.md');
    expect(licensing).toMatch(/images are private/i);
    expect(licensing).toMatch(/complete corresponding source/);
    expect(read('TODO.md')).not.toMatch(/Decide how the source and relinking terms of GNU MP/);
  });
});
