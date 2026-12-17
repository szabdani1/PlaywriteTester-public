import assert from 'node:assert/strict';
import path from 'node:path';
import { describe, test } from 'node:test';
import { ProjectSchema } from '@pwt/shared';
import { composeHookEnv, composeProjectName } from '../src/env/runners.ts';

describe('docker compose', () => {
  test('a compose project of its own per service', () => {
    assert.equal(composeProjectName('backend', 'stack'), 'pwt-backend-stack');
    assert.equal(composeProjectName('My API', 'DB'), 'pwt-my-api-db');
  });

  test('hooks get COMPOSE_PROJECT_NAME and COMPOSE_FILE of the project’s compose service', () => {
    const project = ProjectSchema.parse({
      id: 'backend',
      name: 'Backend',
      repo: { path: '.' },
      services: [{ id: 'stack', runner: 'compose', cwd: 'deploy', files: ['docker-compose.yml', 'docker-compose.test.yml'], url: 'http://localhost:8080' }],
    });
    const checkout = path.resolve('repo');
    assert.deepEqual(composeHookEnv(project, checkout), {
      COMPOSE_PROJECT_NAME: 'pwt-backend-stack',
      COMPOSE_FILE: [path.join(checkout, 'deploy', 'docker-compose.yml'), path.join(checkout, 'deploy', 'docker-compose.test.yml')].join(path.delimiter),
      COMPOSE_PATH_SEPARATOR: path.delimiter,
    });
  });

  test('nothing when there is no compose service, or more than one (ambiguous)', () => {
    const base = { id: 'p', name: 'P', repo: { path: '.' } };
    const processOnly = ProjectSchema.parse({ ...base, services: [{ id: 'web', runner: 'process', command: 'node server.mjs' }] });
    assert.deepEqual(composeHookEnv(processOnly, '/x'), {});
    const two = ProjectSchema.parse({
      ...base,
      services: [
        { id: 'a', runner: 'compose' },
        { id: 'b', runner: 'compose' },
      ],
    });
    assert.deepEqual(composeHookEnv(two, '/x'), {});
  });
});
