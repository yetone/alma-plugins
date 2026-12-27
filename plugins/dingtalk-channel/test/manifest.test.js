import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

test('manifest.json matches Alma integration plugin requirements', async () => {
    const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'));
    assert.equal(manifest.id, 'dingtalk-channel');
    assert.equal(manifest.type, 'integration');
    assert.deepEqual(manifest.permissions, ['channels:register']);
    assert.deepEqual(manifest.activationEvents, ['onStartup']);
    assert.equal(manifest.main, 'main.js');
    assert.equal(manifest.engines.alma, '>=0.4.3123');
    assert.equal(manifest.license, 'MIT');
    assert.ok(await stat(join(root, manifest.main)));

    const schema = manifest.contributes.configuration;
    assert.equal(typeof schema.title, 'string');
    const prop = schema.properties.accounts;
    assert.equal(prop.type, 'string'); // Alma's dialog renders strings as a multiline textarea
    assert.deepEqual(JSON.parse(prop.default), []);
});

test('package.json declares ESM, zero dependencies and a node:test script', async () => {
    const pkg = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));
    assert.equal(pkg.type, 'module');
    assert.equal(pkg.license, 'MIT');
    assert.equal(pkg.dependencies, undefined);
    assert.equal(pkg.devDependencies, undefined);
    assert.match(pkg.scripts.test, /node --test/);
});
