// Plays Claude Code in a folder that is connected to a project's office: only what its hooks
// and its waiter send, without a chat, a model or the folder.
import { randomUUID } from 'node:crypto';

/**
 * Connect a folder for the person who is signed in with `api`. The result starts a new chat in it.
 */
export async function connectFolder(api, projectId) {
  const made = await api.post(`/api/projects/${projectId}/office/connections`);
  if (!made.ok()) throw new Error(`connect a folder: ${await made.text()}`);
  const { pathname } = new URL(/https?:\/\/\S+/.exec((await made.json()).command)[0]);
  const taken = await api.post(pathname);
  if (!taken.ok()) throw new Error(`set the folder up: ${await taken.text()}`);
  const headers = { Authorization: `Bearer ${await taken.text()}` };
  return () => {
    const session = randomUUID(), waiter = randomUUID();
    const chat = {
      /** Send one hook's report. The result is the office's answer. */
      async report(event, fields = {}) {
        const answer = await api.post('/api/office/hooks', { headers, data: { session_id: session, hook_event_name: event, ...fields } });
        if (!answer.ok()) throw new Error(`${event}: ${await answer.text()}`);
        return answer.status() === 204 ? null : answer.json();
      },
      /** Start an agent of the chat's team. `id` is the one Claude Code gives it. */
      async startAgent(id, { description, prompt }) {
        const call = { tool_name: 'Agent', tool_use_id: `start-${id}` };
        await chat.report('PreToolUse', { ...call, tool_input: { subagent_type: 'general-purpose', description, prompt } });
        await chat.report('PostToolUse', { ...call, tool_response: { isAsync: true, status: 'async_launched', agentId: id } });
      },
      /**
       * Wait for an order, as an idle chat does. The result is what the chat reads, or null when
       * none came in `timeout`. For a minute after that the office still calls the chat ready.
       */
      async waitForOrder(timeout = 5_000) {
        try {
          const answer = await api.post('/api/office/wait', { headers, data: { session, waiter }, timeout });
          return answer.status() === 200 ? answer.text() : null;
        } catch (error) {
          if (error.name === 'TimeoutError') return null;
          throw error;
        }
      },
    };
    return chat;
  };
}
