import assert from "node:assert/strict";
import { test } from "node:test";
import { runPipeline, type PipelineDeps } from "../src/pipeline";
import type { State } from "../src/state/store";
import type {
  Digest,
  EnrichedItem,
  EnrichmentVerdict,
  Item,
  PipelineConfig,
  SourceConfig,
} from "../src/types";

const NOW = new Date("2026-03-31T00:00:00.000Z");

function pipelineConfig(overrides: Partial<PipelineConfig["cadence"]> = {}): PipelineConfig {
  return {
    cadence: {
      minQualifyingItems: 3,
      forcePublishAfterDays: 30,
      maxWindowDays: 35,
      bootstrapWindowDays: 7,
      ...overrides,
    },
    limits: { maxItemsPerDigest: 25, maxItemsPerSource: 10 },
    model: {
      baseUrl: "http://localhost:12434/engines/v1",
      name: "ai/gemma3:12b-q4_K_M",
      temperature: 0.2,
      maxTokens: 4096,
    },
    securitySignals: ["CVE-"],
    paths: { sourcesDir: "config/sources", stateDir: "state" },
  };
}

const SOURCES: SourceConfig[] = [
  {
    key: "cloud-native-k8s:example",
    name: "example",
    url: "https://github.com/example/example",
    type: "github_release",
    category: "cloud-native-k8s",
    priority: "CRITICAL",
  },
];

function item(overrides: Partial<Item>): Item {
  return {
    id: "id",
    sourceKey: "cloud-native-k8s:example",
    sourceName: "example",
    category: "cloud-native-k8s",
    priority: "CRITICAL",
    type: "github_release",
    title: "title",
    url: "https://example.com/a",
    publishedAt: "2026-03-30T00:00:00.000Z",
    text: "",
    ...overrides,
  };
}

function enriched(overrides: Partial<EnrichedItem>): EnrichedItem {
  return {
    ...item(overrides),
    qualifying: true,
    severity: 4,
    summary: "summary",
    whyItMatters: "why",
    judgedBy: "model",
    ...overrides,
  };
}

interface HarnessOptions {
  state?: Partial<State>;
  collected?: Item[];
  collectErrors?: string[];
  scanned?: number;
  enriched?: EnrichedItem[];
  publishFails?: boolean;
  env?: Record<string, string>;
  now?: Date;
  pending?: Array<{ path: string; digest: Digest }>;
}

interface Harness {
  deps: PipelineDeps;
  published: Array<{ digest: Digest; parentPageId: string; token: string }>;
  saved: State[];
  pending: Digest[];
  removedPending: string[];
  enrichedInputs: Item[][];
  knownVerdicts: Array<Record<string, EnrichmentVerdict> | undefined>;
  logs: string[];
  warnings: string[];
}

function harness(options: HarnessOptions = {}): Harness {
  const state: State = { sources: {}, buffer: [], ...options.state };
  const published: Harness["published"] = [];
  const saved: State[] = [];
  const pending: Digest[] = [];
  const pendingQueue = (options.pending ?? []).map((entry) => ({ ...entry }));
  const removedPending: string[] = [];
  const enrichedInputs: Item[][] = [];
  const knownVerdicts: Harness["knownVerdicts"] = [];
  const logs: string[] = [];
  const warnings: string[] = [];
  const env = options.env ?? {
    NOTION_TOKEN: "secret",
    NOTION_PARENT_PAGE_ID: "parent-1",
    GITHUB_TOKEN: "gh-token",
  };

  return {
    published,
    saved,
    pending,
    removedPending,
    enrichedInputs,
    knownVerdicts,
    logs,
    warnings,
    deps: {
      collect: async () => ({
        items: options.collected ?? [],
        errors: options.collectErrors ?? [],
        scanned: options.scanned ?? 1,
      }),
      enrich: async (items, _config, enrichOptions) => {
        enrichedInputs.push(items);
        knownVerdicts.push(enrichOptions?.known);
        return options.enriched ?? [];
      },
      publish: async (digest, parentPageId, token) => {
        if (options.publishFails) throw new Error("notion is down");
        published.push({ digest, parentPageId, token });
        return { id: "page-1", url: "https://www.notion.so/page-1" };
      },
      store: {
        load: () => state,
        save: (next) => {
          saved.push(JSON.parse(JSON.stringify(next)) as State);
        },
        savePending: (digest) => {
          pending.push(digest);
          return "state/pending/digest.json";
        },
        listPending: () => pendingQueue.slice(),
        removePending: (file) => {
          removedPending.push(file);
          const index = pendingQueue.findIndex((entry) => entry.path === file);
          if (index >= 0) pendingQueue.splice(index, 1);
        },
      },
      now: () => options.now ?? NOW,
      config: pipelineConfig(),
      sources: SOURCES,
      env: { get: (key) => env[key] },
      log: (line) => logs.push(line),
      warn: (line) => warnings.push(line),
    },
  };
}

function pendingDigest(): Digest {
  return {
    title: "Cloud Native Security Digest — 2026-03-24",
    date: "2026-03-24T00:00:00.000Z",
    windowStart: "2026-03-17T00:00:00.000Z",
    windowEnd: "2026-03-24T00:00:00.000Z",
    items: [],
    omitted: 0,
    sourcesScanned: 1,
    model: "ai/gemma3:12b-q4_K_M",
  };
}

test("publishes a digest when qualifying items reach the minimum", async () => {
  const h = harness({
    collected: [item({ id: "one" }), item({ id: "two" }), item({ id: "three" })],
    enriched: [
      enriched({ id: "one", title: "one" }),
      enriched({ id: "two", title: "two", url: "https://example.com/b" }),
      enriched({ id: "three", title: "three", url: "https://example.com/c" }),
    ],
  });

  const result = await runPipeline(h.deps);

  assert.equal(result.status, "published");
  assert.equal(h.published.length, 1);
  assert.equal(h.published[0].digest.items.length, 3);
  assert.equal(h.published[0].parentPageId, "parent-1");
  assert.equal(h.published[0].token, "secret");
  assert.equal(result.published?.url, "https://www.notion.so/page-1");
  assert.equal(result.exitCode, 0);
  assert.equal(h.pending.length, 0);
});

test("holds the digest and rolls buffered items forward below the minimum", async () => {
  const h = harness({
    collected: [item({ id: "one" }), item({ id: "two" })],
    enriched: [
      enriched({ id: "one", title: "one" }),
      enriched({ id: "two", title: "two", url: "https://example.com/b" }),
    ],
    state: { lastPublishedAt: "2026-03-25T00:00:00.000Z" },
  });

  const result = await runPipeline(h.deps);

  assert.equal(result.status, "held");
  assert.equal(h.published.length, 0);
  assert.equal(h.saved.length, 1);
  assert.deepEqual(
    h.saved[0].buffer.map((entry) => entry.id),
    ["one", "two"],
  );
  assert.equal(h.saved[0].lastPublishedAt, "2026-03-25T00:00:00.000Z");
  assert.equal(result.exitCode, 0);
});

test("keeps non-qualifying items in the buffer after a successful publish", async () => {
  const h = harness({
    collected: [
      item({ id: "one" }),
      item({ id: "two", url: "https://example.com/b" }),
      item({ id: "three", url: "https://example.com/c" }),
      item({ id: "skip", url: "https://example.com/d", title: "docs tweak" }),
    ],
    enriched: [
      enriched({ id: "one", title: "one" }),
      enriched({ id: "two", title: "two", url: "https://example.com/b" }),
      enriched({ id: "three", title: "three", url: "https://example.com/c" }),
      enriched({
        id: "skip",
        title: "docs tweak",
        url: "https://example.com/d",
        qualifying: false,
      }),
    ],
    state: { lastPublishedAt: "2026-03-01T00:00:00.000Z" },
  });

  const result = await runPipeline(h.deps);

  assert.equal(result.status, "published");
  assert.deepEqual(
    h.saved.at(-1)?.buffer.map((entry) => entry.id),
    ["skip"],
  );
  assert.equal(h.saved.at(-1)?.lastPublishedAt, NOW.toISOString());
});

test("bootstraps the digest window from the configured lookback", async () => {
  const h = harness({
    collected: [item({ id: "one" }), item({ id: "two" }), item({ id: "three" })],
    enriched: [
      enriched({ id: "one", title: "one" }),
      enriched({ id: "two", title: "two", url: "https://example.com/b" }),
      enriched({ id: "three", title: "three", url: "https://example.com/c" }),
    ],
  });

  const result = await runPipeline(h.deps, { dryRun: true });

  assert.equal(result.status, "dry-run");
  assert.equal(result.digest?.windowStart, "2026-03-24T00:00:00.000Z");
  assert.equal(result.digest?.windowEnd, NOW.toISOString());
});

test("starts the digest window at the last published digest", async () => {
  const h = harness({
    collected: [item({ id: "one" }), item({ id: "two" }), item({ id: "three" })],
    enriched: [
      enriched({ id: "one", title: "one" }),
      enriched({ id: "two", title: "two", url: "https://example.com/b" }),
      enriched({ id: "three", title: "three", url: "https://example.com/c" }),
    ],
    state: { lastPublishedAt: "2026-03-28T09:30:00.000Z" },
  });

  const result = await runPipeline(h.deps, { dryRun: true });

  assert.equal(result.digest?.windowStart, "2026-03-28T09:30:00.000Z");
});

test("caps the digest window at the maximum lookback", async () => {
  const h = harness({
    collected: [item({ id: "one" }), item({ id: "two" }), item({ id: "three" })],
    enriched: [
      enriched({ id: "one", title: "one" }),
      enriched({ id: "two", title: "two", url: "https://example.com/b" }),
      enriched({ id: "three", title: "three", url: "https://example.com/c" }),
    ],
    state: { lastPublishedAt: "2026-01-01T00:00:00.000Z" },
  });

  const result = await runPipeline(h.deps, { dryRun: true });

  assert.equal(result.digest?.windowStart, "2026-02-24T00:00:00.000Z");
});

test("leaves qualifying items published before the window out of the digest", async () => {
  const h = harness({
    collected: [
      item({ id: "old", title: "old", publishedAt: "2026-03-01T00:00:00.000Z" }),
      item({ id: "one", title: "one" }),
      item({ id: "two", title: "two", url: "https://example.com/b" }),
    ],
    enriched: [
      enriched({ id: "old", title: "old", publishedAt: "2026-03-01T00:00:00.000Z" }),
      enriched({ id: "one", title: "one" }),
      enriched({ id: "two", title: "two", url: "https://example.com/b" }),
    ],
  });

  const result = await runPipeline(h.deps, { dryRun: true });

  assert.deepEqual(
    result.digest?.items.map((entry) => entry.id),
    ["one", "two"],
  );
});

test("forces a digest once the publish interval has elapsed", async () => {
  const h = harness({
    collected: [item({ id: "one" })],
    enriched: [enriched({ id: "one", title: "one" })],
    state: { lastPublishedAt: "2026-02-01T00:00:00.000Z" },
  });

  const result = await runPipeline(h.deps);

  assert.equal(result.status, "published");
  assert.equal(h.published.length, 1);
  assert.deepEqual(
    h.published[0].digest.items.map((entry) => entry.id),
    ["one"],
  );
});

test("a dry run writes no state and publishes nothing", async () => {
  const h = harness({
    collected: [item({ id: "one" }), item({ id: "two" }), item({ id: "three" })],
    enriched: [
      enriched({ id: "one", title: "one" }),
      enriched({ id: "two", title: "two", url: "https://example.com/b" }),
      enriched({ id: "three", title: "three", url: "https://example.com/c" }),
    ],
  });

  const result = await runPipeline(h.deps, { dryRun: true });

  assert.equal(result.status, "dry-run");
  assert.equal(h.published.length, 0);
  assert.equal(h.saved.length, 0);
  assert.equal(h.pending.length, 0);
});

test("a dry run previews a digest below the minimum without touching state or Notion", async () => {
  const h = harness({
    collected: [item({ id: "one" })],
    enriched: [enriched({ id: "one", title: "one" })],
    state: { lastPublishedAt: "2026-03-25T00:00:00.000Z" },
  });

  const result = await runPipeline(h.deps, { dryRun: true });

  assert.equal(result.status, "dry-run");
  assert.deepEqual(result.digest?.items.map((entry) => entry.id), ["one"]);
  assert.equal(result.digest?.windowStart, "2026-03-25T00:00:00.000Z");
  assert.equal(h.published.length, 0);
  assert.equal(h.saved.length, 0);
  assert.equal(h.pending.length, 0);
});

test("a dry run previews an empty digest when nothing qualifies", async () => {
  const h = harness({
    collected: [item({ id: "skip", title: "docs tweak" })],
    enriched: [
      enriched({ id: "skip", title: "docs tweak", qualifying: false }),
    ],
    state: { lastPublishedAt: "2026-03-25T00:00:00.000Z" },
  });

  const result = await runPipeline(h.deps, { dryRun: true });

  assert.equal(result.status, "dry-run");
  assert.deepEqual(result.digest?.items, []);
  assert.equal(h.saved.length, 0);
  assert.equal(h.published.length, 0);
});

test("a forced digest publishes even with no qualifying items", async () => {
  const h = harness({
    collected: [item({ id: "skip", title: "docs tweak" })],
    enriched: [enriched({ id: "skip", title: "docs tweak", qualifying: false })],
    state: { lastPublishedAt: "2026-02-01T00:00:00.000Z" },
  });

  const result = await runPipeline(h.deps);

  assert.equal(result.status, "published");
  assert.equal(h.published.length, 1);
  assert.deepEqual(h.published[0].digest.items, []);
  assert.equal(h.saved.at(-1)?.lastPublishedAt, NOW.toISOString());
});

test("the first run publishes an empty digest rather than staying silent", async () => {
  const h = harness({
    collected: [item({ id: "skip", title: "docs tweak" })],
    enriched: [enriched({ id: "skip", title: "docs tweak", qualifying: false })],
  });

  const result = await runPipeline(h.deps);

  assert.equal(result.status, "published");
  assert.deepEqual(h.published[0].digest.items, []);
});

test("retries a buffered pending digest before collecting", async () => {
  const digest = pendingDigest();
  const h = harness({ pending: [{ path: "state/pending/1.json", digest }] });

  const result = await runPipeline(h.deps);

  assert.deepEqual(h.removedPending, ["state/pending/1.json"]);
  assert.equal(h.published[0].digest.title, digest.title);
  assert.equal(h.published[0].parentPageId, "parent-1");
  assert.equal(h.published[0].token, "secret");
  assert.equal(h.saved.at(-1)?.lastPublishedAt, digest.windowEnd);
  assert.ok(h.logs.some((line) => line.includes("retried pending digest")));
  assert.equal(result.status, "skipped-empty-buffer");
});

test("keeps a pending digest when the retry still fails", async () => {
  const h = harness({
    pending: [{ path: "state/pending/1.json", digest: pendingDigest() }],
    publishFails: true,
  });

  await runPipeline(h.deps);

  assert.deepEqual(h.removedPending, []);
  assert.deepEqual(h.warnings, ["pending digest still failing: notion is down"]);
});

test("a dry run does not retry pending digests", async () => {
  const h = harness({ pending: [{ path: "state/pending/1.json", digest: pendingDigest() }] });

  await runPipeline(h.deps, { dryRun: true });

  assert.deepEqual(h.removedPending, []);
  assert.equal(h.published.length, 0);
});

test("buffers the digest and exits non-zero when publishing fails", async () => {
  const h = harness({
    collected: [item({ id: "one" }), item({ id: "two" }), item({ id: "three" })],
    enriched: [
      enriched({ id: "one", title: "one" }),
      enriched({ id: "two", title: "two", url: "https://example.com/b" }),
      enriched({ id: "three", title: "three", url: "https://example.com/c" }),
    ],
    publishFails: true,
  });

  const result = await runPipeline(h.deps);

  assert.equal(result.status, "publish-failed");
  assert.equal(result.exitCode, 1);
  assert.equal(result.message, "Notion publish failed (buffered at state/pending/digest.json): notion is down");
  assert.deepEqual(
    h.pending.map((digest) => digest.items.map((entry) => entry.id)),
    [["one", "two", "three"]],
  );
  assert.deepEqual(
    h.saved.at(-1)?.buffer.map((entry) => entry.id),
    ["one", "two", "three"],
  );
  assert.equal(h.saved.at(-1)?.lastPublishedAt, undefined);
});

test("exits non-zero when some sources fail to collect", async () => {
  const h = harness({
    collected: [item({ id: "one" }), item({ id: "two" }), item({ id: "three" })],
    enriched: [
      enriched({ id: "one", title: "one" }),
      enriched({ id: "two", title: "two", url: "https://example.com/b" }),
      enriched({ id: "three", title: "three", url: "https://example.com/c" }),
    ],
    collectErrors: ["example: GitHub example/example responded 500"],
    scanned: 1,
  });

  const result = await runPipeline(h.deps);

  assert.equal(result.status, "published");
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.errors, ["example: GitHub example/example responded 500"]);
  assert.deepEqual(h.warnings, ["source failed -> example: GitHub example/example responded 500"]);
  assert.equal(h.published[0].digest.sourcesScanned, 1);
});

test("skips when nothing is buffered and persists state", async () => {
  const h = harness();

  const result = await runPipeline(h.deps);

  assert.equal(result.status, "skipped-empty-buffer");
  assert.equal(h.saved.length, 1);
  assert.equal(h.enrichedInputs.length, 0);
  assert.equal(result.exitCode, 0);
});

test("fails loudly when a GitHub source is enabled without a token", async () => {
  const h = harness({
    env: { NOTION_TOKEN: "secret", NOTION_PARENT_PAGE_ID: "parent-1" },
  });

  await assert.rejects(() => runPipeline(h.deps), {
    message: "GITHUB_TOKEN must be set when a github_release Source is enabled",
  });
  assert.equal(h.published.length, 0);
});

test("does not require a GitHub token when no GitHub source is enabled", async () => {
  const h = harness({ env: { NOTION_TOKEN: "secret", NOTION_PARENT_PAGE_ID: "parent-1" } });
  h.deps.sources = [{ ...SOURCES[0], type: "rss" }];

  const result = await runPipeline(h.deps);

  assert.equal(result.status, "skipped-empty-buffer");
  assert.equal(result.exitCode, 0);
});

test("fails loudly when the Notion environment is incomplete", async () => {
  const h = harness({
    collected: [item({ id: "one" }), item({ id: "two" }), item({ id: "three" })],
    enriched: [
      enriched({ id: "one", title: "one" }),
      enriched({ id: "two", title: "two", url: "https://example.com/b" }),
      enriched({ id: "three", title: "three", url: "https://example.com/c" }),
    ],
    env: { NOTION_TOKEN: "secret", GITHUB_TOKEN: "gh-token" },
  });

  await assert.rejects(() => runPipeline(h.deps), {
    message: "NOTION_TOKEN and NOTION_PARENT_PAGE_ID must be set",
  });
  assert.equal(h.published.length, 0);
});

test("records model judgements for items held in the buffer", async () => {
  const h = harness({
    collected: [
      item({ id: "one" }),
      item({ id: "two", url: "https://example.com/b" }),
      item({ id: "skip", title: "docs tweak", url: "https://example.com/d" }),
    ],
    enriched: [
      enriched({ id: "one", title: "one" }),
      enriched({ id: "two", title: "two", url: "https://example.com/b" }),
      enriched({
        id: "skip",
        title: "docs tweak",
        url: "https://example.com/d",
        qualifying: false,
        judgedBy: "rules",
      }),
    ],
    state: { lastPublishedAt: "2026-03-25T00:00:00.000Z" },
  });

  const result = await runPipeline(h.deps);

  assert.equal(result.status, "held");
  assert.deepEqual(h.saved.at(-1)?.verdicts, {
    one: { qualifying: true, severity: 4, summary: "summary", whyItMatters: "why" },
    two: { qualifying: true, severity: 4, summary: "summary", whyItMatters: "why" },
  });
});

test("passes recorded judgements back to enrichment", async () => {
  const verdicts = {
    one: { qualifying: true, severity: 4, summary: "cached", whyItMatters: "cached why" },
  };
  const h = harness({
    collected: [item({ id: "one" })],
    enriched: [enriched({ id: "one", summary: "cached" })],
    state: { lastPublishedAt: "2026-03-25T00:00:00.000Z", verdicts },
  });

  await runPipeline(h.deps);

  assert.deepEqual(h.knownVerdicts, [verdicts]);
});

test("drops judgements for items a publish removed from the buffer", async () => {
  const h = harness({
    collected: [item({ id: "one" }), item({ id: "two" }), item({ id: "three" })],
    enriched: [
      enriched({ id: "one", title: "one" }),
      enriched({ id: "two", title: "two", url: "https://example.com/b" }),
      enriched({ id: "three", title: "three", url: "https://example.com/c" }),
    ],
    state: { lastPublishedAt: "2026-03-01T00:00:00.000Z" },
  });

  const result = await runPipeline(h.deps);

  assert.equal(result.status, "published");
  assert.deepEqual(h.saved.at(-1)?.verdicts, {});
});
