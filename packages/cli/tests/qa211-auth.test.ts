import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProgram } from '../src/cli/main.js';

let directory: string;
let output: any[];
let requests: { url: URL; method: string }[];
let respond: (url: URL) => Response;
let originalArgv: string[];
let originalExitCode: typeof process.exitCode;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'qa211-auth-'));
  for (const key of Object.keys(process.env).filter(k => k.startsWith('AGENTICFLOW_'))) vi.stubEnv(key, undefined);
  vi.stubEnv('AGENTICFLOW_CLI_DIR', directory);
  vi.stubEnv('AGENTICFLOW_API_KEY', 'test-key');
  vi.stubEnv('AGENTICFLOW_WORKSPACE_ID', 'ws');
  vi.stubEnv('AGENTICFLOW_PROJECT_ID', 'project');
  output = []; requests = [];
  originalArgv = process.argv;
  originalExitCode = process.exitCode;
  process.argv = ['node', 'af', '--json'];
  process.exitCode = undefined;
  vi.spyOn(console, 'log').mockImplementation(s => { output.push(JSON.parse(s)); });
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(process, 'exit').mockImplementation(code => { throw new Error(`EXIT:${code}`); });
  respond = () => Response.json([]);
  vi.stubGlobal('fetch', async (raw: string, options: RequestInit = {}) => {
    const url = new URL(raw);
    requests.push({ url, method: options.method ?? 'GET' });
    return url.pathname === '/v1/health' ? Response.json({ status: 'ok' }) : respond(url);
  });
});
afterEach(() => {
  process.argv = originalArgv; process.exitCode = originalExitCode;
  vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals();
  rmSync(directory, { recursive: true, force: true });
});
async function cli(...args: string[]) {
  await createProgram().exitOverride().parseAsync([...args, '--json'], { from: 'user' });
  return output.at(-1);
}

describe('A12 verified authentication', () => {
  it.each([401, 403, 500])('bootstrap rejects protected API HTTP %s despite healthy public endpoint', async status => {
    respond = () => Response.json({ detail: 'rejected' }, { status });
    const result = await cli('bootstrap', '--compact', '--strict');
    expect(result.auth.authenticated).toBe(false);
    expect(result.auth.health).toBe(true);
    expect(result.data_fresh).toBe(false);
    expect(result.data_errors.agents.status_code).toBe(status);
    expect(process.exitCode).toBe(1);
  });
  it('does not claim fresh data or strict success with no token', async () => {
    vi.stubEnv('AGENTICFLOW_API_KEY', undefined);
    const result = await cli('bootstrap', '--compact', '--strict');
    expect(result.auth.authenticated).toBe(false);
    expect(result.data_fresh).toBe(false);
    expect(process.exitCode).toBe(1);
    expect(requests.every(r => r.url.pathname === '/v1/health')).toBe(true);
  });
  it('accepts an authenticated empty project', async () => {
    const result = await cli('bootstrap', '--compact', '--strict');
    expect(result.auth.authenticated).toBe(true);
    expect(result.data_fresh).toBe(true);
    expect(result.agents).toEqual([]);
    expect(process.exitCode ?? 0).toBe(0);
  });
  it('marks partial snapshots stale and preserves the failing resource', async () => {
    respond = url => url.pathname.includes('workforce') ? Response.json({ detail: 'down' }, { status: 503 }) : Response.json([]);
    const result = await cli('bootstrap', '--compact', '--strict');
    expect(result.auth.authenticated).toBe(true);
    expect(result.data_fresh).toBe(false);
    expect(result.data_errors.workforces.status_code).toBe(503);
    expect(process.exitCode).toBe(1);
  });
  it('does not present malformed resource responses as empty verified data', async () => {
    respond = () => Response.json({ error: 'not an array' });
    const result = await cli('bootstrap', '--compact', '--strict');
    expect(result.auth.authenticated).toBe(false);
    expect(result.data_fresh).toBe(false);
    expect(process.exitCode).toBe(1);
  });
  it.each([401, 403, 500])('doctor strict rejects HTTP %s with a present token', async status => {
    respond = () => Response.json({ detail: 'rejected' }, { status });
    const result = await cli('doctor', '--strict');
    expect(result.token).toBe(true);
    expect(result.authenticated).toBe(false);
    expect(result.auth_status).toBe(status);
    expect(process.exitCode).toBe(1);
  });
  it('doctor checks the configured API host and reports modern env token source', async () => {
    const result = await cli('--base-url', 'https://qa.example.test', 'doctor', '--strict');
    expect(result.authenticated).toBe(true);
    expect(result.tokenSource).toBe('env');
    expect(requests.length).toBeGreaterThanOrEqual(2);
    expect(requests.every(r => r.url.origin === 'https://qa.example.test')).toBe(true);
    expect(process.exitCode ?? 0).toBe(0);
  });
});

describe('A20 connection failures', () => {
  it.each([401, 403, 500])('status preserves HTTP %s instead of reporting no connection', async status => {
    respond = () => Response.json({ detail: 'rejected' }, { status });
    await expect(cli('pixelml', 'status')).rejects.toThrow();
    expect(output.some(row => row.connected === false)).toBe(false);
  });
  it('empty authenticated connections are an optional disconnected provider', async () => {
    expect(await cli('pixelml', 'status')).toMatchObject({ connected: false, optional: true });
    expect(process.exitCode ?? 0).toBe(0);
  });
  it('catalog failures after finding a connection produce a failing exit', async () => {
    respond = url => url.pathname.includes('app_connections') ? Response.json([{ id: 'c', category: 'pixelml', status: 'active' }]) : Response.json({ detail: 'expired' }, { status: 401 });
    await cli('pixelml', 'status');
    expect(output.at(-1).catalog_error).toContain('401');
    expect(process.exitCode).toBe(1);
  });
  it('connection discovery rejects malformed successful responses', async () => {
    respond = () => Response.json({ error: 'invalid response' });
    await expect(cli('pixelml', 'status')).rejects.toThrow();
    expect(output.some(row => row.connected === false)).toBe(false);
  });
  it('external-provider workflow init preserves connection lookup failures', async () => {
    respond = () => Response.json({ detail: 'bad key' }, { status: 401 });
    // Explicit provider override makes this a connection-requiring blueprint.
    await expect(cli('workflow', 'init', '--blueprint', 'gateway-company-brief')).rejects.toThrow();
    expect(output.at(-1)?.code).not.toBe('missing_connection');
    expect(requests.every(r => r.method === 'GET')).toBe(true);
  });
});

it('generic call uses the configured API host too', async () => {
  const result = await cli('--base-url', 'https://qa.example.test', 'call', '--method', 'GET', '--path', '/v1/agents/', '--dry-run');
  expect(result.url).toBe('https://qa.example.test/v1/agents/');
  expect(requests).toHaveLength(0);
});
it('Gateway connection auto-discovery honors the subcommand project override', async () => {
  respond = url => url.pathname.includes('app_connections') ? Response.json([{ id: 'c', category: 'pixelml', status: 'active' }]) : Response.json({ data: [], total: 0 });
  await cli('pixelml', 'tools', 'list', '--project-id', 'other-project');
  expect(requests.find(r => r.url.pathname.includes('app_connections'))!.url.searchParams.get('project_id')).toBe('other-project');
});
it.each(['workflow', 'agent'])('%s Gateway dry-run is offline without credentials', async kind => {
  vi.stubEnv('AGENTICFLOW_API_KEY', undefined);
  await cli(kind, 'init', '--blueprint', kind === 'workflow' ? 'gateway-company-brief' : 'gateway-research-agent', '--dry-run');
  expect(requests).toHaveLength(0);
  expect(output.at(-1).valid).toBe(true);
});
it('native workflow init creates without listing unrelated provider connections', async () => {
  respond = url => url.pathname.includes('app_connections') ? Response.json({ detail: 'not allowed' }, { status: 403 }) : Response.json({ id: 'new-workflow', name: 'hello' });
  await cli('workflow', 'init', '--blueprint', 'llm-hello');
  expect(requests.some(r => r.url.pathname.includes('app_connections'))).toBe(false);
  expect(requests.filter(r => r.method === 'POST')).toHaveLength(1);
});
it('doctor preserves the HTTP status when the health endpoint fails', async () => {
  vi.stubGlobal('fetch', async () => Response.json({ detail: 'unavailable' }, { status: 503 }));
  const result = await cli('doctor', '--strict');
  expect(result.health).toBe(false);
  expect(result.healthStatus).toBe(503);
  expect(process.exitCode).toBe(1);
});
