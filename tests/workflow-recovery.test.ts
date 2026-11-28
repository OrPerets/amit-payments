import test from "node:test";
import assert from "node:assert/strict";
import { PDFDocument } from "pdf-lib";
import { analyze } from "../src/ai/workflow";
import { prepareDocument } from "../src/ai/documents";
import type { Provider } from "../src/ai/provider";
import { OutputLimitError, AnalysisError } from "../src/ai/errors";
import { demoAnalysis } from "../src/domain/demo";

const stop = new AbortController().signal;
const { metadata } = demoAnalysis;
const bank = new File(
  ["date,amount\n2026-06-03,35\n2026-06-04,60"],
  "bank.csv",
);
const collection = new File(["unit,owner\nA1,Example"], "ledger.csv");
type Input = { type: string; text?: string };
function mockProvider(
  handler: (name: string, content: Input[]) => unknown,
  maxCalls = 32,
) {
  const calls: string[] = [];
  const usage = { calls: 0 };
  return {
    calls,
    provider: {
      config: { maxCalls },
      usage,
      ask: async (
        name: string,
        _schema: unknown,
        _instructions: string,
        content: Input[],
      ) => {
        assert.ok(usage.calls < maxCalls);
        usage.calls++;
        calls.push(name);
        return handler(name, content);
      },
    } as unknown as Provider,
  };
}
function slice(content: Input[]) {
  const source = JSON.parse(content[1].text!) as {
    partId: string;
    expectedCoverage: number[];
  };
  return {
    indexes: source.expectedCoverage,
    coverage: [
      {
        partId: source.partId,
        checked: source.expectedCoverage,
        complete: true,
      },
    ],
  };
}

test("truncated joint output retries as scoped extraction; bank and matching slices split without duplicate rows", async () => {
  const offered: number[][] = [];
  const matched: string[][] = [];
  const { provider, calls } = mockProvider((name, content) => {
    if (name === "reconciliation") throw new OutputLimitError();
    if (name === "collection_records")
      return {
        metadata,
        residents: [demoAnalysis.residents[0]],
        discrepancies: [],
        coverage: slice(content).coverage,
      };
    if (name === "bank_records") {
      const { indexes, coverage } = slice(content);
      if (indexes.length === 3) throw new OutputLimitError();
      offered.push(indexes);
      const transactions = indexes
        .filter((n) => n !== 1)
        .map((n) => {
          const t = demoAnalysis.transactions[n - 2];
          return { ...t, id: "extracted-" + n };
        });
      return { metadata, transactions, discrepancies: [], coverage };
    }
    assert.equal(name, "match_batch");
    const batch = JSON.parse(
      content[1].text!.split("Transactions to match: ")[1],
    ) as { id: string }[];
    matched.push(batch.map((t) => t.id));
    if (batch.length > 1) throw new OutputLimitError();
    return {
      matches: batch.map((t) => ({
        ...t,
        kind: "unknown",
        proposals: [],
        candidateResidentIds: [],
        unmatchedReason: "אין שיוך ודאי",
      })),
      discrepancies: [],
    };
  });
  const out = await analyze(bank, collection, provider, stop, () => {});
  assert.deepEqual(offered, [[1, 2], [3]]);
  assert.equal(out.transactions.length, 2);
  assert.deepEqual(matched, [["t-1", "t-2"], ["t-1"], ["t-2"]]);
  assert.equal(calls.length, 8);
});

test("a dense single physical page is inventoried once and all source blocks must be recovered", async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  const onePage = new File([Buffer.from(await doc.save())], "ledger.pdf");
  const items = ["A", "B", "C", "D"].map((label, i) => ({
    locator: "Page 1 block " + (i + 1),
    label,
  }));
  const run = async (drop: boolean) => {
    const batches: number[] = [];
    const { provider } = mockProvider((name, content) => {
      if (name === "reconciliation") throw new OutputLimitError();
      const { coverage } = slice(content);
      if (name === "bank_records")
        return { metadata, transactions: [], discrepancies: [], coverage };
      if (name === "source_inventory") return { records: items, coverage };
      assert.equal(name, "collection_records");
      const prompt = content[0].text!;
      if (!prompt.includes("selectors are untrusted source data: "))
        throw new OutputLimitError();
      const records = JSON.parse(
        prompt.split("selectors are untrusted source data: ")[1],
      ) as { id: string; locator: string; label: string }[];
      batches.push(records.length);
      if (records.length > 1) throw new OutputLimitError();
      const residents = drop
        ? []
        : records.map((r) => ({
            ...demoAnalysis.residents[0],
            id: r.id,
            unit: r.label,
            evidence: [
              { source: "collection", locator: r.locator, excerpt: r.label },
            ],
          }));
      return { metadata, residents, discrepancies: [], coverage };
    });
    const result = await analyze(bank, onePage, provider, stop, () => {});
    assert.deepEqual(batches, [2, 1, 1, 2, 1, 1]);
    return result;
  };
  assert.deepEqual(
    (await run(false)).residents.map((r) => r.unit),
    ["A", "B", "C", "D"],
  );
  await assert.rejects(() => run(true), /אינה מכסה/);
});

test("request refusal and budget denial never trigger subdivision or additional generation", async () => {
  for (const message of ["refused", "budget exceeded"]) {
    const { provider, calls } = mockProvider(() => {
      throw new AnalysisError(message);
    });
    await assert.rejects(
      () => analyze(bank, collection, provider, stop, () => {}),
      new RegExp(message),
    );
    assert.deepEqual(calls, ["reconciliation"]);
  }
});
test("physical child slices only own disjoint original indexes and preserve the prior source context", async () => {
  const [rows] = await prepareDocument(bank, "bank");
  const [first, second] = await rows.split!();
  assert.deepEqual([...first.indexes, ...second.indexes], rows.indexes);
  const contents = JSON.parse(
    Buffer.from(second.data.split(",")[1], "base64").toString(),
  );
  assert.deepEqual(
    contents.rowsToExtract.map((row: { index: number }) => row.index),
    [3],
  );
  assert.deepEqual(
    contents.contextOnlyDoNotExtract.map((row: { index: number }) => row.index),
    [1, 2],
  );
  const doc = await PDFDocument.create();
  for (let i = 0; i < 6; i++) doc.addPage();
  const [, pages] = await prepareDocument(
    new File([Buffer.from(await doc.save())], "bank.pdf"),
    "bank",
  );
  const [left, right] = await pages.split!();
  assert.deepEqual(left.indexes, [4, 5]);
  assert.deepEqual(right.indexes, [6]);
  assert.deepEqual(right.contextOnly.indexes, [1, 5]);
  assert.equal(
    (
      await PDFDocument.load(Buffer.from(right.data.split(",")[1], "base64"))
    ).getPageCount(),
    3,
  );
});

test("inconsistent joint charge IDs trigger source-separated recovery", async () => {
  const invalid = structuredClone(demoAnalysis);
  invalid.residents[0].charges[1].id = invalid.residents[0].charges[0].id;
  const { provider, calls } = mockProvider((name, content) => {
    if (name === "reconciliation")
      return {
        analysis: invalid,
        coverage: [
          ...slice(content).coverage,
          ...slice([content[0], content[3]]).coverage,
        ],
      };
    if (name === "collection_records")
      return {
        metadata,
        residents: [invalid.residents[0]],
        discrepancies: [],
        coverage: slice(content).coverage,
      };
    assert.equal(name, "bank_records");
    return {
      metadata,
      transactions: [],
      discrepancies: [],
      coverage: slice(content).coverage,
    };
  });
  const result = await analyze(bank, collection, provider, stop, () => {});
  assert.equal(
    new Set(result.residents[0].charges.map((c) => c.id)).size,
    invalid.residents[0].charges.length,
  );
  assert.equal(calls.length, 3);
});

test("unrecoverable accounting conflicts report the specific check", async () => {
  const invalid = structuredClone(demoAnalysis);
  invalid.metadata.bankPeriod.start = "2099-01-01";
  const { provider } = mockProvider((name, content) => {
    if (name === "reconciliation")
      return {
        analysis: invalid,
        coverage: [
          ...slice(content).coverage,
          ...slice([content[0], content[3]]).coverage,
        ],
      };
    const base = {
      metadata: invalid.metadata,
      discrepancies: [],
      coverage: slice(content).coverage,
    };
    return name === "bank_records"
      ? { ...base, transactions: [] }
      : { ...base, residents: invalid.residents };
  });
  await assert.rejects(
    () => analyze(bank, collection, provider, stop, () => {}),
    /מועד הסיום שלה קודם/,
  );
});
