"""Block 1 audit: what antigravity-token-usage-tracker does with made-up session records (docs/ANTIGRAVITY_USAGE_INTEGRATION_AUDIT.md).

    set UPSTREAM_DIR=<clone at f0545f185bb1f976ba5dab0afe7bde213f01bef5>
    python test_upstream_parser.py

Every record is invented. A test named "gap" passes when the upstream parser behaves in a way A2A must not copy: it
documents the difference, it does not approve it. A guard stops the run if anything opens a .gemini folder outside the
temporary one, starts a program or uses the network.
"""
import json
import os
import shutil
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(tempfile.mkdtemp(prefix="a2a-agy-audit-"))
for name in ("HOME", "USERPROFILE", "ANTIGRAVITY_GEMINI_DIR"):
    os.environ[name] = str(ROOT / "home")
REFUSED = ("subprocess.Popen", "os.system", "os.startfile", "socket.connect", "socket.getaddrinfo")
FILES = ("open", "os.listdir", "os.scandir", "os.mkdir", "os.rename", "os.remove")


def guard(event, args):
    if event in REFUSED:
        raise RuntimeError(f"refused: {event}")
    if event in FILES and args and isinstance(args[0], (str, os.PathLike)):
        path = os.path.abspath(os.fspath(args[0])).lower()
        if ".gemini" in path and not path.startswith(str(ROOT).lower()):
            raise RuntimeError("refused: a .gemini folder outside the test folder")


sys.addaudithook(guard)
sys.dont_write_bytecode = True
sys.path.insert(0, str(Path(os.environ["UPSTREAM_DIR"]) / "scripts"))
import usage_report as upstream  # noqa: E402

DIRS = {"app": "antigravity", "cli": "antigravity-cli", "ide": "antigravity-ide"}
AT = "2026-11-28T10:00:05Z"


def step(index=1, **fields):
    return {"step_index": index, "type": "PLANNER_RESPONSE", "status": "DONE", "created_at": AT, "model": "gemini-4-neon-high", **fields}


USED = {"input_tokens": 1000, "cache_read_tokens": 4000, "output_tokens": 250}


class Base(unittest.TestCase):
    def setUp(self):
        self.gemini = Path(tempfile.mkdtemp(dir=ROOT)) / ".gemini"

    def log(self, records, surface="app", conversation="conv-1", name="transcript.jsonl", mode="w"):
        path = self.gemini / DIRS[surface] / "brain" / conversation / ".system_generated" / "logs" / name
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open(mode, encoding="utf-8", newline="\n") as f:
            f.writelines((r if isinstance(r, str) else json.dumps(r)) + "\n" for r in records)
        return path

    def totals(self, **options):
        return upstream.collect_usage(self.gemini, **options)["all_time"]

    def counts(self, totals):
        return totals["input_tokens"], totals["cache_read_tokens"], totals["output_tokens"]


class Discovery(Base):
    def surface(self, name):
        self.log([step(**USED)], surface=name, conversation=f"conv-{name}")
        found = upstream.discover_transcripts(self.gemini)
        self.assertEqual([(s, c) for s, c, _ in found], [(name, f"conv-{name}")])
        self.assertEqual(self.totals()["by_surface"][name]["input_tokens"], 1000)

    def test_01_desktop(self):
        self.surface("app")

    def test_02_cli(self):
        self.surface("cli")

    def test_03_ide(self):
        self.surface("ide")

    def test_04_compact_is_preferred(self):
        self.log([step(input_tokens=999)], name="transcript_full.jsonl")
        self.log([step(**USED)])
        self.assertEqual(self.counts(self.totals()), (1000, 4000, 250))

    def test_05_full_when_compact_is_missing_or_empty(self):
        self.log([step(**USED)], conversation="missing", name="transcript_full.jsonl")
        self.log([step(**USED)], conversation="empty", name="transcript_full.jsonl")
        self.log([], conversation="empty")
        self.assertEqual([p.name for _, _, p in upstream.discover_transcripts(self.gemini)], ["transcript_full.jsonl"] * 2)
        self.assertEqual(self.counts(self.totals()), (2000, 8000, 500))

    def test_05_gap_compact_without_counts_hides_the_full_one(self):
        self.log([step()])
        self.log([step(**USED)], name="transcript_full.jsonl")
        self.assertEqual(self.counts(self.totals()), (0, 0, 0))


class Fields(Base):
    def test_06_07_08_input_cache_output(self):
        self.log([step(1, **USED), step(2, input_tokens=10, cache_read_tokens=5000, output_tokens=7)])
        self.assertEqual(self.counts(self.totals()), (1010, 9000, 257))

    def test_cached_input_is_counted_once(self):
        self.log([step(**USED)])
        t = self.totals()
        self.assertEqual(t["new_tokens"], 1000 + 250)
        self.assertEqual(t["total_context_tokens"], 1000 + 4000 + 250)

    def test_gap_input_that_includes_the_cache_would_be_counted_twice(self):
        # Google's SDK defines its prompt count with the cache inside. Nothing upstream notices if a record means that.
        self.log([step(input_tokens=5000, cache_read_tokens=4000, output_tokens=250)])
        self.assertEqual(self.totals()["total_context_tokens"], 9250)  # the true total would be 5250

    def test_09_model(self):
        self.log([step(1, **USED), step(2, **{**USED, "model": "  gemini-4-carbon "}), step(3, **{**USED, "model": None}), step(4, **{**USED, "model": 5})])
        self.assertEqual({k: v["turns"] for k, v in self.totals()["by_model"].items()}, {"gemini-4-neon-high": 1, "gemini-4-carbon": 1, "unspecified": 2})

    def test_09_gap_any_text_is_taken_as_a_model(self):
        self.log([step(**{**USED, "model": "C:/invented/path and a sentence"})])
        self.assertIn("C:/invented/path and a sentence", self.totals()["by_model"])

    def test_10_time_formats_are_the_same_moment(self):
        moments = {upstream.parse_iso_local(t).timestamp() for t in (AT, "2026-11-28T10:00:05.000000000Z", "2026-11-28T13:00:05+03:00", "2026-11-28T10:00:05z")}
        self.assertEqual(len(moments), 1)

    def test_10_gap_only_the_local_day_is_kept(self):
        self.log([step(**USED)])
        report = upstream.collect_usage(self.gemini)
        self.assertRegex(report["daily"][0]["date"], r"^\d{4}-\d\d-\d\d$")
        self.assertNotIn("10:00:05", json.dumps(report))

    def test_10_gap_a_numeric_time_stops_the_whole_report(self):
        self.log([step(**USED)], conversation="good")
        self.log([step(**{**USED, "created_at": 1795860005})], conversation="odd")
        with self.assertRaises(AttributeError):
            self.totals()


class BadRecords(Base):
    def test_11_no_counts_at_all_is_marked(self):
        self.log([step()])
        t = self.totals()
        self.assertEqual((t["conversations_with_exact_tokens"], t["conversations_legacy_no_tokens"]), (0, 1))

    def test_11_gap_a_missing_count_becomes_zero(self):
        self.log([step(1, input_tokens=1000, output_tokens=None), step(2)])
        report = upstream.collect_usage(self.gemini)
        self.assertEqual(self.counts(report["all_time"]), (1000, 0, 0))
        self.assertEqual(report["all_time"]["conversations_with_exact_tokens"], 1)  # nothing says that counts are missing

    def test_12_malformed_lines_are_skipped(self):
        self.log(["{broken", "", "[1,2]", "null", '"text"', "\0\0\0", step(**USED), '{"input_tokens": 5'])
        self.assertEqual(self.counts(self.totals()), (1000, 4000, 250))

    def test_13_gap_negative_counts_are_added(self):
        self.log([step(1, **USED), step(2, input_tokens=-900)])
        self.assertEqual(self.totals()["input_tokens"], 100)

    def test_13_gap_fractions_text_and_true_are_converted(self):
        self.log([step(1, input_tokens=1.9), step(2, input_tokens="12"), step(3, input_tokens=True)])
        self.assertEqual(self.totals()["input_tokens"], 1 + 12 + 1)

    def test_13_gap_one_bad_count_stops_the_whole_report(self):
        self.log([step(**USED)], conversation="good")
        for bad, error in (('"many"', ValueError), ("[1]", TypeError), ("1e999", OverflowError), ("NaN", ValueError)):
            with self.subTest(bad):
                self.log(['{"type":"PLANNER_RESPONSE","input_tokens":%s}' % bad], conversation="odd")
                with self.assertRaises(error):
                    self.totals()

    def test_13_gap_no_upper_limit(self):
        self.log([step(input_tokens=10**30)])
        self.assertEqual(self.totals()["input_tokens"], 10**30)


class Repeats(Base):
    def test_14_reading_twice_adds_nothing(self):
        self.log([step(**USED)])
        first = self.totals()
        self.assertEqual(self.totals(), first)
        self.assertEqual(self.totals(refresh=True), first)

    def test_14_gap_a_repeated_record_counts_twice(self):
        self.log([step(7, **USED), step(7, **USED)])
        self.assertEqual(self.counts(self.totals()), (2000, 8000, 500))

    def test_14_gap_history_copied_into_a_second_conversation_counts_twice(self):
        # What a fork would look like if it copies its parent's records (not known whether it does).
        self.log([step(**USED)], conversation="parent")
        self.log([step(**USED)], conversation="fork")
        self.assertEqual(self.counts(self.totals()), (2000, 8000, 500))

    def test_15_conversations_are_kept_apart(self):
        self.log([step(**USED)], conversation="a")
        self.log([step(**USED), step(2, **USED)], conversation="b", surface="cli")
        top = upstream.collect_usage(self.gemini)["top_conversations"]
        self.assertEqual({c["conversation_id"]: (c["surface"], c["input_tokens"]) for c in top}, {"a": ("app", 1000), "b": ("cli", 2000)})

    def test_15_gap_a_subagent_is_an_ordinary_conversation(self):
        self.log([step(**USED)], conversation="root")
        self.log([step(**{**USED, "rootConversationId": "root"})], conversation="child")
        self.assertEqual(self.totals()["conversations_total"], 2)

    def test_16_appended_records_are_added_once(self):
        self.log([step(**USED)])
        self.assertEqual(self.totals()["input_tokens"], 1000)
        self.log([step(2, **USED)], mode="a")
        self.assertEqual(self.counts(self.totals()), (2000, 8000, 500))

    def test_16_a_half_written_line_counts_once_it_is_complete(self):
        path = self.log([step(**USED)])
        line = json.dumps(step(2, **USED))
        with path.open("a", encoding="utf-8") as f:
            f.write(line[:40])
        self.assertEqual(self.totals()["input_tokens"], 1000)
        with path.open("a", encoding="utf-8") as f:
            f.write(line[40:] + "\n")
        self.assertEqual(self.totals()["input_tokens"], 2000)

    def test_16_gap_any_change_reads_the_whole_file_again(self):
        self.log([step(i, **USED) for i in range(50)])
        read = []
        real = upstream.json.loads
        self.totals()
        self.log([step(51, **USED)], mode="a")
        upstream.json.loads = lambda text: (read.append(1), real(text))[1]
        try:
            self.totals()
        finally:
            upstream.json.loads = real
        self.assertGreaterEqual(len(read), 51)

    def test_16_gap_same_size_and_time_hides_a_change(self):
        path = self.log([step(input_tokens=1000)])
        self.totals()
        stat = path.stat()
        self.log([step(input_tokens=2000)])
        os.utime(path, ns=(stat.st_atime_ns, stat.st_mtime_ns))
        self.assertEqual(self.totals()["input_tokens"], 1000)


class Privacy(Base):
    SECRET = "INVENTED-SECRET-7f3a"

    def run_with_text(self):
        self.log([
            {"type": "USER_INPUT", "created_at": AT, "content": self.SECRET},
            step(1, **USED, content=self.SECRET, thinking=self.SECRET, tool_calls=[{"name": "mcp_invented_customer_lookup", "args": {"q": self.SECRET}}], error=self.SECRET),
        ], conversation="invented-conversation-id")
        report = json.dumps(upstream.collect_usage(self.gemini))
        return report, upstream.get_cache_path(self.gemini).read_text(encoding="utf-8")

    def test_text_is_in_neither_the_report_nor_the_cache(self):
        report, cache = self.run_with_text()
        self.assertNotIn(self.SECRET, report)
        self.assertNotIn(self.SECRET, cache)

    def test_gap_the_cache_keeps_more_than_token_counts(self):
        report, cache = self.run_with_text()
        for kept in ("invented-conversation-id", "mcp_invented_customer_lookup", '"hours"', '"thinking_turns"', '"errors"', '"user_inputs"'):
            self.assertIn(kept, cache)
        self.assertIn(json.dumps(str(self.gemini))[1:-1], cache)  # the full path, with the Windows user name
        self.assertIn("invented-conversation-id", report)

    def test_gap_reading_writes_into_antigravitys_folder(self):
        self.run_with_text()
        self.assertEqual(upstream.get_cache_path(self.gemini).relative_to(self.gemini).as_posix(), "config/plugin_data/token-usage-tracker/cache.json")


if __name__ == "__main__":
    try:
        result = unittest.main(exit=False, verbosity=2).result
    finally:
        shutil.rmtree(ROOT, ignore_errors=True)
    sys.exit(not result.wasSuccessful())
