import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { grammars } from "../scripts/tree-sitter.js";
import { createParser } from "./support/parser.js";
import { representativeSource, scalingWorkloads } from "./support/workloads.js";

const scaleFactors = [1, 2, 4];

const recoveryWorkloads = [
  {
    name: "unclosed brace group bodies",
    units: 256,
    source: (n) => `echo BEFORE\n{\n${"echo INNER\n".repeat(n)}`,
  },
  {
    name: "unclosed do loop bodies",
    units: 256,
    source: (n) => `echo BEFORE\nwhile :; do\n${"echo INNER\n".repeat(n)}`,
  },
  {
    name: "heredoc bodies following unclosed parameter flags",
    units: 64 * 1024,
    source: (n) => `cat <<E\n\${(j)name}\n${"x".repeat(n)}\nE\necho AFTER\n`,
  },
  {
    name: "heredoc bodies with unclosed subscripts",
    units: 1024,
    source: (n) => `cat <<E\n${"$x[1\n".repeat(n)}E\necho AFTER\n`,
  },
  {
    name: "unknown parameter flag sequences",
    units: 1024,
    source: (n) => `echo BEFORE\necho \${(${"?".repeat(n)})name}\necho AFTER\n`,
  },
  {
    name: "unclosed flag arguments before a brace in a heredoc",
    units: 1024,
    source: (n) => `cat <<E\n\${(j)${"x".repeat(n)}}\nE\necho AFTER\n`,
  },
  {
    name: "flag arguments with an invalid final option in a heredoc",
    units: 1024,
    source: (n) => `cat <<E\n\${(g:${"o".repeat(n)}x:)name}\nE\necho AFTER\n`,
  },
  {
    name: "flag arguments ending in an unclosed substitution in a heredoc",
    units: 1024,
    source: (n) => `cat <<E\n\${(j:${"x".repeat(n)}$(\nE\necho AFTER\n`,
  },
  {
    name: "unclosed substitutions following unclosed parameter flags",
    units: 128,
    source: (n) => `echo \${(a${"$(a".repeat(n)}\n`,
  },
  {
    name: "unclosed substitutions in an array parameter operator's operand",
    units: 64,
    source: (n) => `echo \${x:|${"$(".repeat(n)}} NEXT\nprint AFTER\n`,
  },
  {
    name: "damaged select bodies",
    units: 512,
    source: (n) =>
      `echo BEFORE\nselect x in a; do ${") ; ".repeat(n)}done\necho AFTER\n`,
  },
  {
    name: "case items with incomplete pipelines",
    units: 128,
    source: (n) =>
      `echo BEFORE\ncase x in ${"x) echo SAME | ;; ".repeat(n)}esac\necho AFTER\n`,
  },
];

for (const language of grammars) {
  describe(language.name, () => {
    const { parseSummary } = createParser(language);
    const warmupSamples = 1;
    const measurementSamples = 3;
    const ordinaryLimitMs = 1000;
    const durationGrowthLimit = 12;
    const timerAllowanceMs = 20;

    function measure(source, expectedValid = true) {
      const samples = [];
      for (let run = 0; run < warmupSamples + measurementSamples; run++) {
        const summary = parseSummary(source, expectedValid);
        assert.equal(summary.successful, expectedValid);
        if (run >= warmupSamples)
          samples.push(
            summary.duration.secs * 1000 + summary.duration.nanos / 1e6,
          );
      }
      return samples.toSorted((a, b) => a - b)[Math.floor(samples.length / 2)];
    }

    test("representative native source parses without an editing-sized pause", (context) => {
      const durationMs = measure(representativeSource);
      context.diagnostic(
        `${Buffer.byteLength(representativeSource)} bytes: ${durationMs.toFixed(2)} ms`,
      );
      assert.ok(durationMs < ordinaryLimitMs);
    });
    for (const { name, units, source, expectedValid } of [
      ...scalingWorkloads.map((workload) => ({
        ...workload,
        expectedValid: true,
      })),
      ...recoveryWorkloads.map((workload) => ({
        ...workload,
        expectedValid: false,
      })),
    ]) {
      test(`large ${name} scale without an extreme duration increase`, (context) => {
        const durations = scaleFactors.map((factor) =>
          measure(source(units * factor), expectedValid),
        );
        context.diagnostic(`${name}: ${durations.join(" / ")}ms`);
        for (const duration of durations.slice(1)) {
          assert.ok(
            duration <= durations[0] * durationGrowthLimit + timerAllowanceMs,
            name,
          );
        }
      });
    }
  });
}
