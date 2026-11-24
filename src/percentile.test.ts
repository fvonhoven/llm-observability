import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { percentile, percentiles } from "./percentile.ts";

describe("percentile (nearest rank)", () => {
  // Hand computed. n = 10, sorted 10..100 step 10.
  // p50: ceil(0.5 * 10) = rank 5 -> 50
  // p95: ceil(0.95 * 10) = rank 10 -> 100
  // p99: ceil(0.99 * 10) = rank 10 -> 100
  // p10: ceil(0.1 * 10) = rank 1 -> 10
  // p25: ceil(2.5) = rank 3 -> 30
  const ten = [100, 20, 90, 10, 80, 30, 70, 40, 60, 50];

  it("matches hand computed ranks on ten values", () => {
    assert.equal(percentile(ten, 50), 50);
    assert.equal(percentile(ten, 95), 100);
    assert.equal(percentile(ten, 99), 100);
    assert.equal(percentile(ten, 10), 10);
    assert.equal(percentile(ten, 25), 30);
    assert.equal(percentile(ten, 100), 100);
  });

  it("matches hand computed ranks on twenty values", () => {
    // sorted 1..20. p50: ceil(10) = rank 10 -> 10. p95: ceil(19) = rank 19 -> 19.
    // p99: ceil(19.8) = rank 20 -> 20. p5: ceil(1) = rank 1 -> 1. p90: ceil(18) -> 18.
    const twenty = Array.from({ length: 20 }, (_, i) => 20 - i);
    assert.deepEqual(percentiles(twenty, [50, 95, 99, 5, 90]), [10, 19, 20, 1, 18]);
  });

  it("returns the single value for n = 1 and the max for p99 on small n", () => {
    assert.equal(percentile([42], 50), 42);
    assert.equal(percentile([42], 99), 42);
    // n = 3, sorted [5, 7, 9]. p50: ceil(1.5) = rank 2 -> 7. p99: ceil(2.97) = rank 3 -> 9.
    assert.equal(percentile([9, 5, 7], 50), 7);
    assert.equal(percentile([9, 5, 7], 99), 9);
  });

  it("does not mutate its input", () => {
    const input = [3, 1, 2];
    percentile(input, 50);
    assert.deepEqual(input, [3, 1, 2]);
  });

  it("returns 0 on empty input and rejects p outside (0, 100]", () => {
    assert.equal(percentile([], 50), 0);
    assert.throws(() => percentile([1], 0));
    assert.throws(() => percentile([1], 101));
  });
});
