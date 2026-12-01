import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { buildOpenCodePollQuery, buildOpenCodeEarlierQuery, messageItems, OPENCODE_PARTS_QUERY } from "../mods/agent-chat/opencode-data.js";

const MESSAGES = `create table session_v2(id text, model text, title text, directory text, parent_id text, time_created int, time_updated int);
create table session_message(id text primary key, session_id text, type text, seq int, time_created int, time_updated int, data text);
insert into session_v2 values('ses_1', '{}', 'T', '/p', null, 1, 1);
insert into session_message values('m1','ses_1','assistant',1,1,10,'{"content":[{"type":"text","text":"old inline"}]}');
insert into session_message values('m2','ses_1','user',2,1,20,'{"text":"hi"}');
insert into session_message values('m3','ses_1','assistant',3,1,30,'{"content":[]}');`;
const PARTS = `create table session_part(message_id text, session_id text, ordinal int, type text, time_updated int, data text);
insert into session_part values('m3','ses_1',1,'text',90,'{"type":"text","text":"new reply"}');
insert into session_part values('m3','ses_1',0,'reasoning',40,'{"type":"reasoning","text":"hm"}');`;

const run = (schema, sql) => JSON.parse(execFileSync("sqlite3", ["-json", ":memory:", `${schema}\n${sql}`], { encoding: "utf8" }) || "[]");
const poll = (schema, options) =>
  run(schema, buildOpenCodePollQuery({ sessionId: "ses_1", ...options })).filter((row) => row.kind === "message");
const texts = (row) => messageItems(row.seq, row.type, JSON.parse(row.data)).items.map((item) => item.text);

test("2.4 replies come from session_part, in order; older ones stay inline", () => {
  const rows = poll(MESSAGES + PARTS, { parts: true });
  assert.deepEqual(rows.map(texts), [["old inline"], ["hi"], ["hm", "new reply"]]);
});

test("a part that changes without its message row is polled again", () => {
  const rows = poll(MESSAGES + PARTS, { parts: true, since: 80, knownSessionId: "ses_1" });
  assert.deepEqual(rows.map((row) => [row.seq, row.time_updated]), [[3, 90]]);
});

test("the tail limit counts messages, and earlier pages carry parts", () => {
  assert.deepEqual(poll(MESSAGES + PARTS, { parts: true, limit: 1 }).map((row) => row.seq), [3]);
  const earlier = run(MESSAGES + PARTS, buildOpenCodeEarlierQuery({ sessionId: "ses_1", beforeSeq: 4, limit: 2, parts: true }));
  assert.deepEqual(earlier.map((row) => row.seq), [3, 2]);
  assert.deepEqual(texts(earlier[0]), ["hm", "new reply"]);
});

test("a store without session_part is detected and still readable", () => {
  assert.equal(run(MESSAGES, OPENCODE_PARTS_QUERY).length, 0);
  assert.equal(run(MESSAGES + PARTS, OPENCODE_PARTS_QUERY).length, 1);
  assert.deepEqual(poll(MESSAGES, {}).map((row) => row.seq), [1, 2, 3]);
});
