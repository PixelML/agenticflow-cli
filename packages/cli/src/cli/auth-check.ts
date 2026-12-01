import { APIError, type AgenticFlowClient } from '@pixelml/agenticflow-sdk';

export interface ReadError {
  message: string;
  status_code?: number;
}

export function describeReadError(error: unknown): ReadError {
  return {
    message: error instanceof Error ? error.message : String(error),
    ...(error instanceof APIError ? { status_code: error.statusCode } : {}),
  };
}

/** A public health response or a nonempty token cannot verify authentication. */
export async function checkAuthentication(client: AgenticFlowClient, token: string | null, limit = 1) {
  if (!token) return { authenticated: false, agents: [] as unknown[], error: { message: 'No API key configured.' } as ReadError };
  try {
    const agents = await client.agents.list({ limit });
    if (!Array.isArray(agents) || agents.some(row => !row || typeof row !== 'object' || Array.isArray(row))) {
      throw new Error('Invalid agents response: expected a list of agent records.');
    }
    return { authenticated: true, agents, error: null };
  } catch (error) {
    return { authenticated: false, agents: [] as unknown[], error: describeReadError(error) };
  }
}
