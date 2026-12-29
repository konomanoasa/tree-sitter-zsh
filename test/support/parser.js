import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before } from "node:test";
import Parser from "tree-sitter";
import {
  buildParser,
  createTreeSitter,
  grammars,
} from "../../scripts/tree-sitter.js";
import { assertSourceEnd } from "./cst.js";

export function createParser(language) {
  const parser = new Parser();
  parser.setLanguage(language);
  return parser;
}

function applyEdits(source, edits) {
  let bytes = Buffer.from(source);
  for (const edit of edits) {
    const { byte, deleteBytes, insert } = edit;
    const description = JSON.stringify(edit);
    assert.ok(
      Number.isSafeInteger(byte) && byte >= 0,
      `invalid byte offset: ${description}`,
    );
    assert.ok(
      Number.isSafeInteger(deleteBytes) && deleteBytes >= 0,
      `invalid deletion length: ${description}`,
    );
    assert.equal(typeof insert, "string", `invalid insertion: ${description}`);
    assert.ok(
      byte <= bytes.length && deleteBytes <= bytes.length - byte,
      `edit exceeds ${bytes.length} source bytes: ${description}`,
    );
    bytes = Buffer.concat([
      bytes.subarray(0, byte),
      Buffer.from(insert),
      bytes.subarray(byte + deleteBytes),
    ]);
  }
  return bytes;
}

function formatEdit({ byte, deleteBytes, insert }) {
  return `${byte} ${deleteBytes} ${insert}`;
}

export function createCliParser(grammar = grammars[0]) {
  let runner;
  let library;
  before(() => {
    runner = createTreeSitter();
    library = buildParser(runner);
  });
  after(() => runner?.close());
  let sequence = 0;

  function runParse(source, flags, edits = []) {
    const file = join(runner.directory, `${sequence++}.${grammar.name}`);
    writeFileSync(file, source);
    const result = runner.run([
      "parse",
      "--lib-path",
      library,
      "--lang-name",
      grammar.name,
      ...flags,
      ...(edits.length ? ["--edits", ...edits.map(formatEdit)] : []),
      "--",
      file,
    ]);
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return result;
  }

  function parse(source, edits = []) {
    const result = runParse(source, ["--cst"], edits);
    return {
      status: result.status,
      hasError: /^[0-9: \t-]+•/m.test(result.stdout),
      output: result.stdout,
      stderr: result.stderr,
    };
  }

  function valid(source, edits = []) {
    const result = parse(source, edits);
    assert.equal(result.status, 0, result.output + result.stderr);
    assert.equal(result.hasError, false, result.output + result.stderr);
    assertSourceEnd(result.output, applyEdits(source, edits));
    return result.output;
  }

  function parseSummary(source, expectedValid = true) {
    const result = runParse(source, ["--quiet", "--json-summary"]);
    assert.ok(result.status === 0 || result.status === 1, result.stderr);
    const jsonStart = result.stdout.indexOf("{\n");
    assert.ok(jsonStart >= 0, result.stdout + result.stderr);
    const report = JSON.parse(result.stdout.slice(jsonStart));
    const [summary] = report.parse_summaries;
    assert.equal(report.source_count, 1);
    if (expectedValid) {
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.equal(summary.successful, true, result.stdout);
    }
    assert.equal(summary.bytes, Buffer.byteLength(source));
    return summary;
  }

  return { parse, valid, parseSummary };
}
