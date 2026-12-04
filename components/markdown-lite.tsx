import { Fragment } from "react";

/**
 * Minimal markdown renderer for the assistant's chat replies (bold,
 * bullet/numbered lists, GFM tables, paragraphs with line breaks). The
 * model emits plain GFM-ish markdown but the app has no markdown package
 * installed — this covers what it actually produces without pulling in
 * react-markdown.
 */
export function MarkdownLite({ text }: { text: string }) {
  const blocks = parseBlocks(text);
  return (
    <div className="space-y-1.5">
      {blocks.map((block, blockIndex) => {
        const key = `b-${blockIndex}`;
        if (block.type === "ul") {
          return (
            <ul key={key} className="list-disc space-y-0.5 pl-4">
              {block.lines.map((line, i) => (
                <li key={i}>{renderInline(line, `${key}-${i}`)}</li>
              ))}
            </ul>
          );
        }
        if (block.type === "ol") {
          return (
            <ol key={key} className="list-decimal space-y-0.5 pl-4">
              {block.lines.map((line, i) => (
                <li key={i}>{renderInline(line, `${key}-${i}`)}</li>
              ))}
            </ol>
          );
        }
        if (block.type === "table") {
          return (
            <div key={key} className="overflow-x-auto rounded-lg border border-border/70">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="bg-foreground/5">
                    {block.header.map((cell, i) => (
                      <th
                        key={i}
                        className="border-b border-border/70 px-2 py-1 font-medium"
                      >
                        {renderInline(cell, `${key}-h-${i}`)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {block.rows.map((row, r) => (
                    <tr key={r} className="border-b border-border/70 last:border-0">
                      {row.map((cell, c) => (
                        <td key={c} className="px-2 py-1 align-top">
                          {renderInline(cell, `${key}-${r}-${c}`)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          );
        }
        return (
          <p key={key}>
            {block.lines.map((line, i) => (
              <Fragment key={i}>
                {i > 0 && <br />}
                {renderInline(line, `${key}-${i}`)}
              </Fragment>
            ))}
          </p>
        );
      })}
    </div>
  );
}

type Block =
  | { type: "ul" | "ol" | "p"; lines: string[] }
  | { type: "table"; header: string[]; rows: string[][] };

const TABLE_ROW = /^\|(.+)\|$/;
// A GFM header-separator row, e.g. "|---|:--:|---|" or "| - | - |".
const TABLE_SEPARATOR = /^\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)+\|?$/;

function splitTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function parseBlocks(text: string): Block[] {
  const lines = text.split("\n");
  const blocks: Block[] = [];
  let breakPending = false;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i].trim();
    if (line === "") {
      breakPending = true;
      i++;
      continue;
    }

    if (TABLE_ROW.test(line) && TABLE_SEPARATOR.test((lines[i + 1] ?? "").trim())) {
      const header = splitTableRow(line);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && TABLE_ROW.test(lines[i].trim())) {
        rows.push(splitTableRow(lines[i]));
        i++;
      }
      blocks.push({ type: "table", header, rows });
      breakPending = false;
      continue;
    }

    const bullet = /^[-*]\s+(.*)/.exec(line);
    const numbered = /^\d+[.)]\s+(.*)/.exec(line);
    const last = blocks[blocks.length - 1];
    if (bullet) {
      if (!breakPending && last?.type === "ul") last.lines.push(bullet[1]);
      else blocks.push({ type: "ul", lines: [bullet[1]] });
    } else if (numbered) {
      if (!breakPending && last?.type === "ol") last.lines.push(numbered[1]);
      else blocks.push({ type: "ol", lines: [numbered[1]] });
    } else {
      if (!breakPending && last?.type === "p") last.lines.push(line);
      else blocks.push({ type: "p", lines: [line] });
    }
    breakPending = false;
    i++;
  }

  return blocks;
}

function renderInline(line: string, keyPrefix: string) {
  return line
    .split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
    .filter((part) => part !== "")
    .map((part, index) => {
      const key = `${keyPrefix}-${index}`;
      if (part.startsWith("**") && part.endsWith("**")) {
        return <strong key={key}>{part.slice(2, -2)}</strong>;
      }
      if (part.startsWith("`") && part.endsWith("`")) {
        return (
          <code key={key} className="rounded bg-foreground/10 px-1 py-0.5 text-[0.85em]">
            {part.slice(1, -1)}
          </code>
        );
      }
      return <Fragment key={key}>{part}</Fragment>;
    });
}
