import assert from "node:assert/strict";

function sourceEndPoint(source) {
  const bytes = Buffer.from(source);
  let row = 0;
  for (const byte of bytes) if (byte === 0x0a) row++;
  return `${row}:${bytes.length - bytes.lastIndexOf(0x0a) - 1}`;
}

function readRoot(cst, expectedEnd) {
  const root =
    /^[0-9]+:[0-9]+ +- +([0-9]+:[0-9]+) +(•?)([^ \n]+)(?: |\n|$)/.exec(cst);
  assert.ok(root, "parser produced no CST root");
  assert.equal(root[1], expectedEnd, "root must reach the edited source end");
  return { kind: root[3], hasError: root[2] === "•" };
}

function lineOffsets(bytes) {
  const offsets = [0];
  const newlineByte = 0x0a;
  for (const [index, byte] of bytes.entries()) {
    if (byte === newlineByte) offsets.push(index + 1);
  }
  return offsets;
}

function* cstRows(output) {
  for (const line of output.split("\n")) {
    const match = /^([0-9]+:[0-9]+) +- +([0-9]+:[0-9]+)( +)([^\n]*)$/.exec(
      line,
    );
    if (!match) continue;
    const [, start, end, padding, label] = match;
    const recovery = label.startsWith("•");
    const content = recovery ? label.slice(1) : label;
    if (content.startsWith("`")) continue;
    const width = line.indexOf("-") - 1;
    const depth =
      padding.length - Math.max(0, width - end.length) + Number(recovery);
    yield { start, end, depth, content, line, recovery };
  }
}

function parseCst(output) {
  const entries = [];
  for (const { content, depth, line, start, end, recovery } of cstRows(
    output,
  )) {
    entries.push({ content, depth, line, range: `${start}-${end}`, recovery });
  }
  return entries;
}

function nodeIdentity(entry) {
  const field = entry.content.match(/^([a-z_]+): /)?.[1];
  let type =
    field === undefined ? entry.content : entry.content.slice(field.length + 2);
  if (!type.startsWith('"')) type = type.replace(/[ ]+`[^\n]*$/, "");
  if (type.startsWith("•"))
    return { field, type: type.slice(1), recovery: true };
  return { field, type, recovery: entry.recovery };
}

function pointOffset(bytes, offsets, point) {
  const [row, column] = point.split(":").map(Number);
  const offset = offsets[row];
  assert.notEqual(offset, undefined, `point exceeds source: ${point}`);
  const lineEnd =
    row + 1 < offsets.length ? offsets[row + 1] - 1 : bytes.length;
  assert.ok(column <= lineEnd - offset, `column exceeds source: ${point}`);
  return offset + column;
}

export function sourceNodes(output, source) {
  const bytes = Buffer.isBuffer(source) ? source : Buffer.from(source);
  const offsets = lineOffsets(bytes);
  const entries = parseCst(output);
  assert.ok(entries.length > 0, output);
  return entries.map((entry) => {
    const [start, end] = entry.range
      .split("-")
      .map((point) => pointOffset(bytes, offsets, point));
    assert.ok(end >= start, `reversed source range: ${entry.range}`);
    return {
      depth: entry.depth,
      ...nodeIdentity(entry),
      start,
      end,
      text: bytes.subarray(start, end).toString(),
    };
  });
}

export function assertSourceEnd(output, bytes) {
  const root = readRoot(output, sourceEndPoint(bytes));
  assert.equal(root.kind, "program", output);
  assert.equal(root.hasError, false, output);
}
