import { describe, expect, it } from "vitest";
import { getBlueprint, listBlueprints } from "../src/cli/company-blueprints.js";

const scripts = listBlueprints().flatMap(blueprint =>
  (blueprint.workflowNodes ?? [])
    .filter(node => node.nodeType === "run_javascript")
    .map(node => ({ blueprint: blueprint.id, node: node.name, code: node.inputConfig?.code })),
);

function execute(blueprintId: string, nodeName: string, input: Record<string, unknown>) {
  const code = getBlueprint(blueprintId)?.workflowNodes?.find(node => node.name === nodeName)?.inputConfig?.code;
  if (typeof code !== "string") throw new Error(`Missing script ${blueprintId}/${nodeName}`);
  return new Function("args", `${code}\nreturn execute(args);`)({ input });
}

describe("bundled executable blueprint code", () => {
  it.each(scripts)("$blueprint / $node compiles before being deployed", ({ code }) => {
    expect(typeof code).toBe("string");
    expect(() => new Function(String(code))).not.toThrow();
  });

  it("extracts real email sender, subject, URLs and attachment names", () => {
    expect(execute("phishing-risk-review-pack", "extract_email_indicators", {
      email_text: "From: billing@example.com\nSubject: Urgent payment\nOpen https://example.com/invoice then http://example.org/help). Attachment invoice_1.html",
    })).toMatchObject({
      sender: "billing@example.com",
      subject: "Urgent payment",
      urls: ["https://example.com/invoice", "http://example.org/help"],
      attachment_mentions: ["invoice_1.html"],
      urgency_hits: 1,
    });
  });

  it("extracts review ratings with whitespace and computes the average", () => {
    expect(execute("app-review-digest-pack", "split_reviews", {
      review_batch: "5 stars | Good\n---\n2  stars | Slow\n---\n1 star | Crashes",
    })).toMatchObject({
      count: 3,
      avg_rating: 2.67,
      reviews: [{ id: 1, rating: 5 }, { id: 2, rating: 2 }, { id: 3, rating: 1 }],
    });
  });

  it("removes unprovided image assets from signature text", () => {
    const blueprint = listBlueprints().find(item => item.workflowNodes?.some(node => node.name === "sanitize_signature_packet"));
    if (!blueprint) throw new Error("Missing signature blueprint");
    expect(execute(blueprint.id, "sanitize_signature_packet", {
      packet: '<img src="https://img.icons8.com/logo.png">Contact Joseph. https://img.icons8.com/icon.png "approved"',
    })).toEqual({ content: 'Contact Joseph.  "approved"' });
  });
});
