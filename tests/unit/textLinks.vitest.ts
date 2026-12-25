import { describe, expect, it } from "vitest";
import { splitMessageLinks } from "../../src/features/chat/utils/textLinks";

describe("safe message linkification", () => {
  it("linkifies valid https:// URLs while preserving trailing punctuation", () => {
    expect(splitMessageLinks("Check https://example.com/path?a=1.")).toEqual([
      { type: "text", value: "Check " },
      {
        type: "link",
        value: "https://example.com/path?a=1",
        href: "https://example.com/path?a=1",
      },
      { type: "text", value: "." },
    ]);
  });

  it("never linkifies http:, javascript:, data:, or URLs with credentials", () => {
    const unsafe = [
      "http://example.com",
      "javascript:alert(1)",
      "data:text/html,<script>",
      "https://user:pass@example.com/secret",
      "https://localhost/internal",
    ];
    for (const input of unsafe) {
      expect(splitMessageLinks(input).every((s) => s.type === "text")).toBe(
        true,
      );
    }
  });
});
