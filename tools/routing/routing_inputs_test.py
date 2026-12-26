import datetime
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET
import zipfile

spec = importlib.util.spec_from_file_location("routing_inputs", Path(__file__).with_name("routing-inputs.py"))
inputs = importlib.util.module_from_spec(spec)
spec.loader.exec_module(inputs)
FIXTURE = Path(__file__).resolve().parents[2] / "docker/motis/fixtures/station-frequency"


class RoutingInputsTest(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.root = Path(self.temporary.name)

    def tearDown(self):
        self.temporary.cleanup()

    def test_archive_rejects_traversal_and_duplicate_flattened_files(self):
        for names in [["../stops.txt"], ["one/stops.txt", "two/stops.txt"]]:
            archive = self.root / "bad.zip"
            with zipfile.ZipFile(archive, "w") as output:
                for name in names:
                    output.writestr(name, "stop_id\n1\n")
            destination = self.root / str(len(names))
            with self.assertRaises(ValueError):
                inputs.extract_archive(archive, destination)
            self.assertFalse((self.root / "stops.txt").exists())

    def test_archive_rejects_symlinks(self):
        archive = self.root / "link.zip"
        with zipfile.ZipFile(archive, "w") as output:
            entry = zipfile.ZipInfo("stops.txt")
            entry.external_attr = 0o120777 << 16
            output.writestr(entry, "/etc/passwd")
        with self.assertRaises(ValueError):
            inputs.extract_archive(archive, self.root / "extracted")

    def test_osm_download_reuses_cache_and_preserves_it_after_failed_validation(self):
        destination = self.root / "source.osm.pbf"
        def download(_url, output, **_options):
            output.write_bytes(b"new PBF")
            return {"sha256": "new", "bytes": 7}
        with patch.object(inputs, "download", side_effect=download) as fetch, patch.object(inputs.subprocess, "run"):
            inputs.download_osm("https://example.com/map.pbf", destination, 168)
            inputs.download_osm("https://example.com/map.pbf", destination, 168)
            self.assertEqual(fetch.call_count, 1)
        with patch.object(inputs, "download", side_effect=download), patch.object(inputs.subprocess, "run", side_effect=ValueError("invalid PBF")):
            with self.assertRaises(ValueError):
                inputs.download_osm("https://example.com/other.pbf", destination, 168)
        self.assertEqual(destination.read_bytes(), b"new PBF")
        self.assertEqual(json.loads(destination.with_suffix(".download.json").read_text())["url"], "https://example.com/map.pbf")
        self.assertFalse(destination.with_suffix(".download.pbf").exists())
        with self.assertRaises(ValueError):
            inputs.download_osm("http://example.com/map.pbf", destination, 168)

    def test_service_date_and_references_are_checked(self):
        feed = self.root / "feed"
        shutil.copytree(FIXTURE / "gtfs", feed)
        summary = inputs.validate_feed(feed, datetime.date(2019, 5, 1))
        self.assertEqual(summary["activeTrips"], 2)
        with (feed / "trips.txt").open("a") as output:
            output.write("F,S1,DECLARATION_ONLY,,\n")
        summary = inputs.validate_feed(feed, datetime.date(2019, 5, 1))
        self.assertEqual(summary["activeTrips"], 2)
        self.assertEqual(summary["tripsWithoutUsableStopTimes"], 1)
        with self.assertRaises(ValueError):
            inputs.validate_feed(feed, datetime.date(2019, 5, 2))
        with (feed / "stop_times.txt").open("a") as output:
            output.write("F1,00:12:00,00:12:00,UNKNOWN,3\n")
        with self.assertRaises(ValueError):
            inputs.validate_feed(feed, datetime.date(2019, 5, 1))

    @unittest.skipUnless(shutil.which("osmium"), "osmium is required for the OSM pipeline")
    def test_osm_preserves_vehicle_nodes_references_access_and_real_platform_levels(self):
        original = (FIXTURE / "source.osm").read_bytes()
        destination = self.root / "prepared.osm.pbf"
        inputs.preprocess_osm(FIXTURE / "source.osm", destination)
        document = ET.fromstring(subprocess.check_output(["osmium", "cat", str(destination), "-f", "osm"]))
        node = document.find("node[@id='1']")
        tags = {tag.attrib["k"]: tag.attrib["v"] for tag in node.findall("tag")}
        self.assertNotIn("public_transport", tags)
        self.assertEqual(tags["access"], "no")
        self.assertEqual(tags["level"], "-2")
        self.assertEqual(tags["railway"], "stop")
        self.assertIsNotNone(document.find("way[@id='100']/nd[@ref='1']"))
        platform = document.find("node[@id='20']")
        platform_tags = {tag.attrib["k"]: tag.attrib["v"] for tag in platform.findall("tag")}
        self.assertEqual(platform_tags["public_transport"], "platform")
        self.assertEqual(platform_tags["level"], "-2")
        self.assertEqual((FIXTURE / "source.osm").read_bytes(), original)
        self.assertEqual(json.loads(destination.with_suffix(".metadata.json").read_text())["inputVersion"], "official-inputs-v1")
        with self.assertRaises(ValueError):
            inputs.preprocess_osm(FIXTURE / "source.osm", destination)


if __name__ == "__main__":
    unittest.main()
