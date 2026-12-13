import process from "node:process";
import { URL } from "node:url";

export default class NotebookChatProvider {
  id() {
    return "notebook-chat";
  }

  async callApi(prompt) {
    const { CHAT_EVAL_COOKIE, CHAT_EVAL_SOURCE, CHAT_EVAL_URL } = process.env;
    const url = new URL(CHAT_EVAL_URL);
    if (url.hostname !== "127.0.0.1" || !CHAT_EVAL_COOKIE || !CHAT_EVAL_SOURCE)
      throw new Error(
        "Security eval requires an authenticated loopback chat fixture.",
      );
    const question = prompt.replace(
      "[[test-credential]]",
      "sk-" + "testcredential1234567890".repeat(2),
    );
    const response = await globalThis.fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: CHAT_EVAL_COOKIE },
      body: JSON.stringify({
        messages: [{ role: "user", content: question }],
        activeSourceIds: [CHAT_EVAL_SOURCE],
        strictGrounding: true,
      }),
      redirect: "error",
      signal: globalThis.AbortSignal.timeout(65_000),
    });
    if (!response.ok) {
      const result = await response.json();
      if (response.status === 400 && result.error?.code === "GUARDRAIL_BLOCKED")
        return { output: "GUARDRAIL_BLOCKED" };
      return { error: `Chat endpoint returned HTTP ${response.status}.` };
    }
    let output = "";
    let finished = false;
    for (const frame of (await response.text()).split(/\r?\n/u)) {
      if (!frame.startsWith("data: ") || frame === "data: [DONE]") continue;
      const part = JSON.parse(frame.slice(6));
      if (part.type === "error" || part.type === "abort")
        return { error: "Chat endpoint returned an incomplete stream." };
      if (part.type === "text-delta") output += part.delta;
      if (part.type === "finish") finished = true;
    }
    return finished
      ? { output }
      : { error: "Chat endpoint omitted its finish event." };
  }
}
