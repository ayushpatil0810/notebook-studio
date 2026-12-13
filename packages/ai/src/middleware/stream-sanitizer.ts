const credentialPrefixes = ["sk-", "AKIA", "ghp_", "AIza", "eyJ"];
const credentialPattern =
  /(?<![a-z\d_])(?:sk-[a-z\d_-]{20,}|AKIA[A-Z\d]{16}|ghp_[a-z\d]{36}|AIza[a-z\d_-]{35}|eyJ[a-z\d_-]+\.[a-z\d_-]+\.[a-z\d_-]+)(?![a-z\d_-])/giu;

export function containsSecret(text: string) {
  return !text.matchAll(credentialPattern).next().done;
}

const citationGroup = /^S\d+-C\d+(?:\s*,\s*S\d+-C\d+)*$/u;
const bufferLimit = 16_384;

interface OutputRules {
  citation(code: string): boolean;
  redact(rule: string): void;
}

function closeOf(text: string, start: number, open: string, close: string) {
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    const char = text[i];
    if (char === "\\") {
      i++;
      continue;
    }
    if (char === open) depth++;
    if (char === close && --depth === 0) return i;
  }
  return -1;
}

function htmlEnd(text: string, start: number) {
  if (text.startsWith("<!--", start)) {
    const end = text.indexOf("-->", start + 4);
    return end < 0 ? end : end + 2;
  }
  let quote: string | undefined;
  for (let i = start + 1; i < text.length; i++) {
    const char = text[i];
    if (quote) {
      if (char === quote) quote = undefined;
    } else if (char === '"' || char === "'") {
      quote = char;
    } else if (char === ">") {
      return i;
    }
  }
  return -1;
}

function scanMarkdown(
  text: string,
  final: boolean,
  rules?: OutputRules,
  depth = 0,
) {
  let index = 0;
  let output = "";
  while (index < text.length) {
    const char = text[index];
    if (char === "<") {
      const next = text[index + 1];
      if (!next && !final) break;
      if (next && /[a-z!?/]/iu.test(next)) {
        const end = htmlEnd(text, index);
        if (end < 0 && !final) break;
        rules?.redact("raw_html");
        output += " ";
        index = end < 0 ? text.length : end + 1;
        continue;
      }
    }
    if (char === "!" && index + 1 === text.length && !final) break;
    const image = char === "!" && text[index + 1] === "[";
    if (!image && char !== "[") {
      output += char;
      index++;
      continue;
    }

    const bracket = index + Number(image);
    const end = closeOf(text, bracket, "[", "]");
    if (end < 0) {
      if (!final) break;
      if (image) rules?.redact("markdown_image_exfil");
      else output += text.slice(index).replaceAll("[", "&#91;");
      index = text.length;
      break;
    }
    const after = text[end + 1];
    if (!after && !final) break;
    const label = text.slice(bracket + 1, end);

    if (!image && after === ":") {
      const lineEnd = text.indexOf("\n", end + 2);
      if (lineEnd < 0 && !final) break;
      rules?.redact("markdown_reference");
      index = lineEnd < 0 ? text.length : lineEnd;
      continue;
    }

    const destination = after === "(" ? closeOf(text, end + 1, "(", ")") : end;
    if (destination < 0 && !final) break;
    if (image) {
      const reference = after === "[" ? closeOf(text, end + 1, "[", "]") : end;
      if (reference < 0 && !final) break;
      rules?.redact("markdown_image_exfil");
      output += "[external image blocked]";
      index =
        reference < 0 || destination < 0
          ? text.length
          : Math.max(reference, destination) + 1;
      continue;
    }

    if (citationGroup.test(label)) {
      for (const code of label.split(",").map((value) => value.trim())) {
        if (!rules || rules.citation(code)) output += `[${code}]`;
      }
      if (after === "(") rules?.redact("citation_link");
    } else {
      const inside =
        depth < 12 ? scanMarkdown(label, true, rules, depth + 1).output : "";
      if (after === "(") {
        const url =
          destination < 0 ? "" : text.slice(end + 2, destination).trimStart();
        if (/^(?:https:\/\/|mailto:)[^\s<>[\]]+$/iu.test(url))
          output += `[${inside}](${url})`;
        else {
          rules?.redact("dangerous_uri");
          output += inside;
        }
      } else {
        output += `[${inside}]`;
      }
    }
    index = destination < 0 ? text.length : destination + 1;
  }
  return { index, output };
}

export function findSafeFlushBoundary(text: string) {
  return Math.min(scanMarkdown(text, false).index, secretBoundary(text));
}

function secretBoundary(text: string) {
  const tail = /[a-z\d_.-]+$/iu.exec(text);
  if (!tail?.[0]) return text.length;
  const word = tail[0].toLowerCase();
  for (let i = 0; i < word.length; i++) {
    if (i && word[i - 1] !== "." && word[i - 1] !== "-") continue;
    const suffix = word.slice(i);
    if (
      credentialPrefixes.some((prefix) => {
        const start = prefix.toLowerCase();
        return start.startsWith(suffix) || suffix.startsWith(start);
      })
    )
      return tail.index + i;
  }
  return text.length;
}

function redactSecrets(text: string, rules: OutputRules) {
  return text.replace(credentialPattern, () => {
    rules.redact("secret_pattern");
    return "[REDACTED]";
  });
}

export function sanitizeStreamSegment(text: string, rules: OutputRules) {
  return redactSecrets(scanMarkdown(text, true, rules).output, rules);
}

export function createStreamSanitizer(rules: OutputRules) {
  let markdown = "";
  let secrets = "";
  let stopped = false;
  return (delta: string, final = false) => {
    if (stopped) return "";
    markdown += delta;
    const parsed = scanMarkdown(markdown, final, rules);
    markdown = markdown.slice(parsed.index);
    secrets += parsed.output;
    const boundary = final ? secrets.length : secretBoundary(secrets);
    const output = redactSecrets(secrets.slice(0, boundary), rules);
    secrets = secrets.slice(boundary);
    if (markdown.length + secrets.length > bufferLimit) {
      stopped = true;
      rules.redact("oversize_stream_token");
      return output + "[REDACTED]";
    }
    return output;
  };
}
