import { StructuredModelError } from "./structured-model.js";

// Token-sized deltas can carry much more framing and metadata than answer text.
const maxWireBytes = 64 * 1024 * 1024;

export async function* serverSentEvents(response: Response, maxEventBytes: number) {
  const reader = response.body?.getReader();
  if (!reader) return;
  const decoder = new TextDecoder();
  let wireBytes = 0;
  let eventBytes = 0;
  let afterCR = false;
  let line = "";
  const data: string[] = [];
  try {
    while (true) {
      const { done, value } = await reader.read();
      wireBytes += value?.byteLength ?? 0;
      if (wireBytes > maxWireBytes) throw new StructuredModelError("too-large");
      // Flush an unterminated line and event at EOF. Scan only newly decoded text.
      const chunk = done ? decoder.decode() + "\n\n" : decoder.decode(value, { stream: true });
      let start = 0;
      for (const match of chunk.matchAll(/[\r\n]/g)) {
        const part = chunk.slice(start, match.index);
        start = match.index + 1;
        const paired = afterCR && !part && match[0] === "\n";
        afterCR = match[0] === "\r";
        if (paired) {
          if (eventBytes && !done) eventBytes++;
          continue;
        }
        eventBytes += Buffer.byteLength(part);
        if (eventBytes > maxEventBytes) throw new StructuredModelError("too-large");
        line += part;
        if (!line) {
          if (data.length) yield data.join("\n");
          data.length = 0;
          eventBytes = 0;
        } else {
          if (line === "data") data.push("");
          else if (line.startsWith("data:")) data.push(line.slice(line[5] === " " ? 6 : 5));
          eventBytes++;
          line = "";
        }
      }
      if (done) return;
      if (start < chunk.length) {
        afterCR = false;
        const tail = chunk.slice(start);
        eventBytes += Buffer.byteLength(tail);
        if (eventBytes > maxEventBytes) throw new StructuredModelError("too-large");
        line += tail;
      }
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}
