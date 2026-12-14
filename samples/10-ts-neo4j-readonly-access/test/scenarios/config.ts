// @provenance new

/**
 * Configuration loading and validation, URI sanitisation and the redaction choke-point. Every secret value below is
 * synthetic; URIs that carry userinfo are assembled at run time so the source holds no credential-bearing URL.
 */
import assert from 'node:assert/strict';
import { cfgOf } from '../helpers/fake-driver.ts';
import type { Scenario } from './lib.ts';

/** A URI with userinfo (user name and secret before the host), built from parts. */
const withUserinfo = (scheme: string, user: string, secret: string, hostPort: string): string => `${scheme}:${'//'}${user}:${secret}@${hostPort}`;

/** A synthetic secret containing a space and a ')', both URI-terminator characters for the redaction regex. */
const SPLITTABLE = 'Qv7 tail)Zx9';

export const configScenarios = {
  configLoadsProfilesFromAnEnvironmentMap: ((lib) => {
    const env = {
      GRAPH_URI: 'bolt://localhost:7687',
      GRAPH_URI_ARCHIVE: 'neo4j://db.example.com:7688',
      GRAPH_DATABASE_PRIMARY: ' inventory ',
      GRAPH_USERNAME: 'reader',
      GRAPH_PASSWORD: 'test-password',
    };
    const cfg = lib.loadGraphConfig(env, [{ id: 'primary' }, { id: 'archive', defaultDatabase: 'history' }, { id: 'scratch' }]);
    assert.deepEqual(cfg.profiles, [
      { profile_id: 'primary', uri: 'bolt://localhost:7687', database: 'inventory', credentials_present: true },
      { profile_id: 'archive', uri: 'neo4j://db.example.com:7688', database: 'history', credentials_present: true },
      { profile_id: 'scratch', uri: 'bolt://localhost:7687', database: null, credentials_present: true },
    ]);
    assert.deepEqual(
      [cfg.queryTimeoutMs, cfg.connectTimeoutMs, cfg.maxRetryTimeMs, cfg.maxRows],
      [15000, 8000, 15000, 200],
      'defaults when the numeric settings are absent',
    );
    assert.deepEqual(cfg.warnings, []);
    const noPassword = lib.loadGraphConfig({ ...env, GRAPH_PASSWORD: '   ' }, [{ id: 'primary' }]);
    assert.equal(noPassword.profiles[0]?.credentials_present, false, 'a blank password is no password');
    assert.equal(noPassword.password, null);
  }) as Scenario,

  configValidatesNumericSettingsAndWarnsByKeyOnly: ((lib) => {
    const cfg = lib.loadGraphConfig(
      {
        GRAPH_QUERY_TIMEOUT_MS: '500',
        GRAPH_CONNECT_TIMEOUT_MS: 'not-a-number-but-maybe-a-secret',
        GRAPH_MAX_RETRY_TIME_MS: '1e4',
        GRAPH_MAX_ROWS: ' 50 ',
      },
      [],
    );
    assert.equal(cfg.queryTimeoutMs, 1000, 'below the minimum: clamped');
    assert.equal(cfg.connectTimeoutMs, 8000, 'not an integer: default');
    assert.equal(cfg.maxRetryTimeMs, 15000, 'exponent form is not accepted: default');
    assert.equal(cfg.maxRows, 50, 'surrounding whitespace is trimmed');
    assert.equal(cfg.warnings.length, 3);
    assert.ok(cfg.warnings.some((w) => w.startsWith('GRAPH_QUERY_TIMEOUT_MS: outside 1000..120000')));
    assert.ok(cfg.warnings.some((w) => w.startsWith('GRAPH_CONNECT_TIMEOUT_MS: not a decimal integer')));
    assert.ok(!cfg.warnings.join('\n').includes('maybe-a-secret'), 'warnings never echo a value');
    for (const bad of ['-5', '+5', '0x10', '5.0', '12abc', '9999999999']) {
      const w: string[] = [];
      assert.equal(lib.readBoundedInt({ K: bad }, 'K', 7, 1, 100, w), 7, `'${bad}' falls back to the default`);
      assert.equal(w.length, 1, `'${bad}' is reported`);
    }
    const w: string[] = [];
    assert.equal(lib.readBoundedInt({ K: '100000' }, 'K', 7, 1, 100, w), 100, 'above the maximum: clamped');
    assert.equal(lib.readBoundedInt({}, 'K', 7, 1, 100, w), 7, 'absent: default, silently');
    assert.equal(w.length, 1);
  }) as Scenario,

  configRejectsInvalidProfileLists: ((lib) => {
    assert.throws(() => lib.loadGraphConfig({}, [{ id: 'Primary' }]), /invalid profile id/);
    assert.throws(() => lib.loadGraphConfig({}, [{ id: 'a-b' }]), /invalid profile id/);
    assert.throws(() => lib.loadGraphConfig({}, [{ id: 'a' }, { id: 'a' }]), /duplicate profile id/);
  }) as Scenario,

  configSanitisesUrisForReports: ((lib) => {
    assert.equal(lib.sanitizeUriForReport(withUserinfo('bolt', 'reader', 'test-pw', 'db.example.com:7690') + '/x?y=1'), 'bolt://db.example.com:7690');
    assert.equal(lib.sanitizeUriForReport('neo4j+s://db.example.com'), 'neo4j+s://db.example.com:7687', 'default port');
    assert.equal(lib.sanitizeUriForReport(null), '<unconfigured>');
    assert.equal(lib.sanitizeUriForReport('not a uri at all'), '<unparseable-uri>');
    assert.equal(lib.sanitizeUriForReport('bolt://'), '<unparseable-uri>');
  }) as Scenario,

  configRedactsSecretsAndUriUserinfo: ((lib) => {
    const cfg = cfgOf({ username: 'svc-reader', password: 'test-password' });
    const text = `auth failed for svc-reader with test-password at ${withUserinfo('bolt', 'svc-reader', 'test-password', 'db.example.com:7687')}/db`;
    const out = lib.redactText(text, cfg);
    assert.ok(!out.includes('test-password'), 'password removed');
    assert.ok(!out.includes('svc-reader'), 'non-default username removed');
    assert.ok(out.includes('bolt://db.example.com:7687'), 'URI reduced to <scheme>://<host>:<port>');
    assert.ok(out.includes('[redacted]'), 'placeholder visible');
    const stock = lib.redactText("database 'neo4j' via Neo4j/5.0", cfgOf({ username: 'neo4j', password: 'test-password' }));
    assert.equal(stock, "database 'neo4j' via Neo4j/5.0", 'the stock username is not scrubbed');
  }) as Scenario,

  configRedactionScrubsSecretsBeforeSplittingUris: ((lib) => {
    // A secret containing a URI terminator would be cut in two by the URI regex if URIs were rewritten first, and its
    // tail would survive. Scrubbing whole secret values first prevents that.
    const cfg = cfgOf({ username: 'neo4j', password: SPLITTABLE });
    const text = `connect failed: ${withUserinfo('bolt', 'neo4j', SPLITTABLE, 'db.example.com:7687')}`;
    const out = lib.redactText(text, cfg);
    for (const fragment of ['Qv7', 'tail', 'Zx9']) assert.ok(!out.includes(fragment), `no fragment '${fragment}' of the secret survives: ${out}`);
    assert.equal(out, 'connect failed: bolt://db.example.com:7687');
  }) as Scenario,

  configRedactionTruncatesLongText: ((lib) => {
    const out = lib.redactText('x'.repeat(1000), cfgOf());
    assert.equal(out.length, lib.MAX_DIAGNOSTIC_CHARS + 1, 'truncated, plus the ellipsis');
    assert.ok(out.endsWith('…'));
  }) as Scenario,

  configToDiagnosticKeepsOnlySafeCodesAndRedactedMessages: ((lib) => {
    const cfg = cfgOf({ password: 'test-password' });
    const err = Object.assign(new Error(`login with test-password failed at ${withUserinfo('bolt', 'neo4j', 'test-password', 'db.example.com')}`), {
      code: 'Neo.ClientError.Security.Unauthorized',
      cause: new Error('nested payload with test-password'),
    });
    const d = lib.toDiagnostic(err, cfg);
    assert.deepEqual(Object.keys(d).sort(), ['code', 'message'], 'only code and message');
    assert.equal(d.code, 'Neo.ClientError.Security.Unauthorized');
    assert.ok(!JSON.stringify(d).includes('test-password'), 'no secret in the diagnostic');
    assert.equal(lib.toDiagnostic({ code: 'free text: with spaces', message: 'm' }, cfg).code, 'ERROR', 'free-text code collapses');
    assert.equal(lib.toDiagnostic('plain string', cfg).message, 'plain string');
    assert.equal(lib.toDiagnostic(null, cfg).code, 'ERROR');
  }) as Scenario,

  configToDiagnosticNeverThrows: ((lib) => {
    // Regression for P10-D04: toDiagnostic runs inside catch blocks, so it must not throw for any thrown value.
    const cfg = cfgOf();
    const hostile = [
      Object.create(null) as unknown,
      { toString: () => { throw new Error('no string form'); } },
      Object.defineProperty({}, 'code', { get: () => { throw new Error('hostile getter'); } }),
    ];
    for (const value of hostile) {
      const d = lib.toDiagnostic(value, cfg);
      assert.equal(d.code, 'ERROR');
      assert.equal(d.message, '<diagnostic suppressed: unreadable error value>');
    }
  }) as Scenario,
};
