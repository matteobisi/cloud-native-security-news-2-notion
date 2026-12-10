import assert from "node:assert/strict";
import { test } from "node:test";
import { describeError } from "../src/errors";

test("returns the error message when there is no cause", () => {
  assert.equal(describeError(new Error("Notion POST /pages responded 400")), "Notion POST /pages responded 400");
});

test("appends the cause code that fetch hides", () => {
  const error = new TypeError("fetch failed", {
    cause: Object.assign(new Error("self-signed certificate in certificate chain"), {
      code: "SELF_SIGNED_CERT_IN_CHAIN",
    }),
  });

  assert.equal(describeError(error), "fetch failed (SELF_SIGNED_CERT_IN_CHAIN)");
});

test("falls back to the cause message when it has no code", () => {
  const error = new TypeError("fetch failed", { cause: new Error("socket closed") });

  assert.equal(describeError(error), "fetch failed (socket closed)");
});
