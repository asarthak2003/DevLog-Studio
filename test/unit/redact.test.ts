import * as assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { classifyCommand } from '../../src/core/classify';
import { redactCommand } from '../../src/core/redact';

describe('redactCommand (20+ realistic command lines)', () => {
  it('returns null when mode is off or command is excluded', () => {
    assert.equal(redactCommand('npm test', { mode: 'off' }), null);
    assert.equal(redactCommand('ssh user@prod-server', { mode: 'full' }), null);
    assert.equal(redactCommand('gpg --decrypt secrets.asc', { mode: 'namesOnly' }), null);
    assert.equal(redactCommand('pass show db/prod', { mode: 'full' }), null);
    assert.equal(redactCommand('aws configure list', { mode: 'full' }), null);
  });

  it('extracts executable and subcommand only in namesOnly mode', () => {
    assert.equal(redactCommand('npm test -- --watch', { mode: 'namesOnly' }), 'npm test');
    assert.equal(redactCommand('git commit -m "secret message"', { mode: 'namesOnly' }), 'git commit');
    assert.equal(redactCommand('docker compose up --build', { mode: 'namesOnly' }), 'docker compose');
    assert.equal(redactCommand('API_KEY=12345 node server.js', { mode: 'namesOnly' }), 'node server.js');
  });

  it('redacts tokens, passwords, URLs, env assignments, and high-entropy strings in full mode', () => {
    const cases: Array<[string, (out: string) => void]> = [
      [
        'curl -H "Authorization: Bearer mySecretToken123456" https://api.example.com',
        (o) => assert.ok(!o.includes('mySecretToken123456') && o.includes('Bearer ***')),
      ],
      [
        'git clone https://sarthak:mySuperPass@github.com/org/repo.git',
        (o) => assert.ok(!o.includes('mySuperPass') && o.includes('https://***:***@github.com')),
      ],
      [
        'ovsx publish ext.vsix -p ovsxap_AdLLKWXIqcjd1HWZcAMy9vQdmKJWuOIWUVOr',
        (o) => assert.ok(!o.includes('ovsxap_') && o.includes('-p ***')),
      ],
      [
        'npm login --token=npm_1234567890abcdef1234567890abcdef',
        (o) => assert.ok(!o.includes('1234567890') && o.includes('--token=***')),
      ],
      [
        'mysql -u root -p myDbPass123 mydb',
        (o) => assert.ok(!o.includes('myDbPass123') && o.includes('-p ***')),
      ],
      [
        'docker login --password "top secret pass" registry.io',
        (o) => assert.ok(!o.includes('top secret pass') && o.includes('--password ***')),
      ],
      [
        'AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY aws s3 ls',
        (o) => assert.ok(!o.includes('wJalrXUtnFEMI') && o.includes('AWS_SECRET_ACCESS_KEY=***')),
      ],
      [
        'DATABASE_PASSWORD="p@ssword!" node migrate.js',
        (o) => assert.ok(!o.includes('p@ssword!') && o.includes('DATABASE_PASSWORD=***')),
      ],
      [
        'gh auth login --with-token ghp_1234567890abcdefghijklmnop',
        (o) => assert.ok(!o.includes('ghp_1234567890')),
      ],
      [
        'export OPENAI_KEY=sk-proj-1234567890abcdefghijklmnop',
        (o) => assert.ok(!o.includes('sk-proj-')),
      ],
      [
        'python script.py --api-key=abcdef1234567890abcdef1234567890',
        (o) => assert.ok(!o.includes('abcdef1234567890')),
      ],
      [
        'echo eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.sig',
        (o) => assert.ok(!o.includes('eyJhbGci')),
      ],
      [
        'curl https://example.com --header "X-Key: 9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08"',
        (o) => assert.ok(!o.includes('9f86d081884c7d659a2feaa0c55ad015')),
      ],
    ];

    for (const [cmd, check] of cases) {
      const out = redactCommand(cmd, { mode: 'full' });
      assert.ok(out !== null, `Expected non-null output for: ${cmd}`);
      check(out);
    }
  });

  it('handles custom redactPatterns safely without crashing on invalid regexes', () => {
    let invalidCaught = '';
    const out = redactCommand('deploy --env=staging --tenant=acme-corp', {
      mode: 'full',
      extraPatterns: ['acme-corp', '[invalid-regex'],
      onInvalidPattern: (pat) => {
        invalidCaught = pat;
      },
    });
    assert.equal(out, 'deploy --env=staging --tenant=***');
    assert.equal(invalidCaught, '[invalid-regex');
  });
});

describe('classifyCommand', () => {
  it('classifies test, build, install, lint, git, docker, run, and other commands', () => {
    assert.equal(classifyCommand('npm test'), 'test');
    assert.equal(classifyCommand('pytest -v'), 'test');
    assert.equal(classifyCommand('npx tsc --noEmit'), 'lint');
    assert.equal(classifyCommand('npm run build'), 'build');
    assert.equal(classifyCommand('npm install picomatch'), 'install');
    assert.equal(classifyCommand('git push origin uat'), 'git');
    assert.equal(classifyCommand('docker compose up'), 'docker');
    assert.equal(classifyCommand('npm run dev'), 'run');
    assert.equal(classifyCommand('echo hello'), 'other');
  });
});
