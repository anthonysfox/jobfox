import Anthropic from "@anthropic-ai/sdk";

/** Like clientReturning, but answers each request with the next message in order. */
export function clientReturningSequence(messages: Record<string, unknown>[]) {
  const requests: Record<string, unknown>[] = [];
  const client = new Anthropic({
    apiKey: "test-key",
    maxRetries: 0,
    fetch: (_url, init) => {
      requests.push(JSON.parse(init?.body as string) as Record<string, unknown>);
      const message = messages[requests.length - 1];
      if (!message) throw new Error(`Unexpected request #${requests.length}`);
      return Promise.resolve(
        new Response(
          JSON.stringify({
            id: `msg_${requests.length}`,
            type: "message",
            role: "assistant",
            model: "claude-test",
            stop_sequence: null,
            stop_details: null,
            stop_reason: "end_turn",
            usage: {
              input_tokens: 100,
              output_tokens: 50,
              cache_read_input_tokens: 0,
              cache_creation_input_tokens: 0,
            },
            ...message,
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    },
  });
  return { client, requests };
}

/** A structured-output response carrying this JSON. */
export const jsonMessage = (data: unknown) => ({
  content: [{ type: "text", text: JSON.stringify(data) }],
});
