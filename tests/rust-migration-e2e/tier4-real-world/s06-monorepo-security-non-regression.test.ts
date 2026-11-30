import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  closeServerHandles,
  configureOfflineTestEnv,
  resolveRepoRoot,
  restoreTestEnv,
} from '../helpers/rust-e2e-harness';

interface PackageJsonShape {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

function collectEslintRcFiles(rootDir: string): string[] {
  const found: string[] = [];
  for (const entry of fs.readdirSync(rootDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === '.next' || entry.name === 'target') {
      continue;
    }
    const full = path.join(rootDir, entry.name);
    if (entry.isDirectory()) {
      found.push(...collectEslintRcFiles(full));
    } else if (/^\.eslintrc/i.test(entry.name)) {
      found.push(full);
    }
  }
  return found;
}

describe('Tier 4 — Scenario 6: Monorepo Supply-Chain, ESLint & Security Non-Regression (F2, F3, F9, F11)', () => {
  const repoRoot = resolveRepoRoot();

  before(() => {
    configureOfflineTestEnv();
  });

  after(async () => {
    await closeServerHandles();
    restoreTestEnv();
  });

  it('S06-01: DEP-02 exceljs/no-xlsx, DEP-04 ESLint v9 flat config, next.config.ts security/CSP, and AUTH-02/AUTH-12 Docker invariants hold', async () => {
    // 1. DEP-02: xlsx absent from root package.json, apps/web/package.json, pnpm-lock.yaml, network/import/route.ts; exceljs preserved
    const rootPkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'package.json'), 'utf8'),
    ) as PackageJsonShape;
    const webPkg = JSON.parse(
      fs.readFileSync(path.join(repoRoot, 'apps', 'web', 'package.json'), 'utf8'),
    ) as PackageJsonShape;
    const lockContent = fs.readFileSync(path.join(repoRoot, 'pnpm-lock.yaml'), 'utf8');
    const importRouteContent = fs.readFileSync(
      path.join(repoRoot, 'apps', 'web', 'src', 'app', 'api', 'v1', 'admin', 'network', 'import', 'route.ts'),
      'utf8',
    );

    assert.equal(rootPkg.dependencies?.xlsx, undefined);
    assert.equal(rootPkg.devDependencies?.xlsx, undefined);
    assert.equal(webPkg.dependencies?.xlsx, undefined);
    assert.equal(webPkg.devDependencies?.xlsx, undefined);
    assert.equal(
      webPkg.dependencies?.['@repo/rust-core'],
      'workspace:*',
      'apps/web/package.json must declare @repo/rust-core: workspace:*',
    );
    assert.ok(webPkg.dependencies?.exceljs, 'apps/web/package.json must retain exceljs (DEP-02)');
    assert.ok(lockContent.includes('exceljs:'), 'pnpm-lock.yaml must retain exceljs');
    assert.doesNotMatch(lockContent, /\n\s+xlsx:/);
    assert.doesNotMatch(importRouteContent, /from\s+['"]xlsx['"]/);

    // 2. DEP-04: ESLint v9 flat config active, zero .eslintrc* across apps/* and packages/*
    assert.ok(
      fs.existsSync(path.join(repoRoot, 'apps', 'web', 'eslint.config.mjs')),
      'apps/web/eslint.config.mjs must exist',
    );
    const eslintMajor = Number((webPkg.devDependencies?.eslint ?? '').replace(/^[^\d]*/, '').split('.')[0]);
    assert.ok(eslintMajor >= 9, `Expected eslint >= 9 in apps/web, got ${webPkg.devDependencies?.eslint}`);

    const legacyRcFiles = [
      ...collectEslintRcFiles(path.join(repoRoot, 'apps')),
      ...collectEslintRcFiles(path.join(repoRoot, 'packages')),
    ];
    assert.deepEqual(legacyRcFiles, [], `Legacy .eslintrc* files forbidden: ${legacyRcFiles.join(', ')}`);

    // 3. F9 + F11: next.config.ts preserves standalone, serverExternalPackages, poweredByHeader:false, dangerouslyAllowSVG:false, CSP
    const prevStandalone = process.env.NEXT_FORCE_STANDALONE;
    process.env.NEXT_FORCE_STANDALONE = 'true';
    try {
      const nextConfigMod = (await import('../../../apps/web/next.config')) as {
        default: {
          output?: string;
          poweredByHeader?: boolean;
          serverExternalPackages?: string[];
          images?: { dangerouslyAllowSVG?: boolean };
          headers?: () => Promise<Array<{ source: string; headers: Array<{ key: string; value: string }> }>>;
        };
      };
      const cfg = nextConfigMod.default;
      assert.equal(cfg.output, 'standalone');
      assert.equal(cfg.poweredByHeader, false);
      assert.equal(cfg.images?.dangerouslyAllowSVG, false);
      assert.ok(
        cfg.serverExternalPackages?.includes('@repo/rust-core'),
        'next.config.ts serverExternalPackages must include @repo/rust-core (M2)',
      );
      assert.ok(cfg.serverExternalPackages?.includes('exceljs'));

      const hdrRules = (await cfg.headers?.()) ?? [];
      const rootRule = hdrRules.find((r) => r.source === '/:path*');
      assert.ok(rootRule, 'Expected /:path* security headers rule in next.config.ts');
      const csp = rootRule.headers.find((h) => h.key === 'Content-Security-Policy');
      assert.ok(csp && csp.value.includes("default-src 'self'"), 'Strict CSP must be preserved');
    } finally {
      if (prevStandalone === undefined) {
        delete process.env.NEXT_FORCE_STANDALONE;
      } else {
        process.env.NEXT_FORCE_STANDALONE = prevStandalone;
      }
    }

    // 4. AUTH-02 & AUTH-12: fail-closed compose secrets, pinned tags, Redis requirepass, non-root Dockerfile + HEALTHCHECK
    const compose = fs.readFileSync(path.join(repoRoot, 'docker', 'docker-compose.yml'), 'utf8');
    assert.match(compose, /\$\{JWT_SECRET:\?/);
    assert.match(compose, /\$\{HMAC_ACTION_SECRET:\?/);
    assert.match(compose, /\$\{TELEGRAM_WEBHOOK_SECRET:\?/);
    assert.match(compose, /--requirepass/);
    assert.doesNotMatch(compose, /:latest\b/i);
    assert.doesNotMatch(compose, /user:\s*["']?root["']?/i);
    assert.match(compose, /no-new-privileges:true/);
    assert.match(compose, /cap_drop:/);
    assert.match(compose, /- ALL/);

    const dockerfile = fs.readFileSync(path.join(repoRoot, 'apps', 'web', 'Dockerfile'), 'utf8');
    assert.match(dockerfile, /HEALTHCHECK\b/);
    assert.match(dockerfile, /standalone/);
    assert.match(dockerfile, /USER\s+nextjs/);
  });
});
