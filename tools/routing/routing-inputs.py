"""Download public schedules and reject incomplete or expired archives before import."""

import argparse
import csv
import datetime
import hashlib
import json
from pathlib import Path, PurePosixPath
import shutil
import stat
import time
import urllib.request
from urllib.parse import urlparse
import subprocess
import xml.etree.ElementTree as ET
import zipfile
from zoneinfo import ZoneInfo


SPTRANS_URL = (
    "https://www.sptrans.com.br/umbraco/Surface/PerfilDesenvolvedor/"
    "BaixarGTFS?memberName=sptrans"
)
ARTESP_PACKAGE = "https://dadosabertos.artesp.sp.gov.br/api/3/action/package_show?id=gtfs"
MAX_ARCHIVE_BYTES = 1024**3
MAX_EXTRACTED_BYTES = 8 * 1024**3


def download(url, destination, max_bytes=MAX_ARCHIVE_BYTES):
    for attempt in range(3):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "metro-routing-refresh/1"})
            with urllib.request.urlopen(request, timeout=120) as response:
                digest = hashlib.sha256()
                size = 0
                expected_size = int(response.headers.get("Content-Length", "0"))
                with destination.open("wb") as output:
                    while chunk := response.read(1024 * 1024):
                        size += len(chunk)
                        if size > max_bytes:
                            raise ValueError("Source archive exceeds the download limit")
                        digest.update(chunk)
                        output.write(chunk)
                if expected_size and size != expected_size:
                    raise ValueError("Source download did not match its declared size")
                return {"bytes": size, "sha256": digest.hexdigest()}
        except (OSError, ValueError):
            if attempt == 2:
                raise
            time.sleep(2 ** attempt)


def download_osm(url, destination, max_age_hours):
    if urlparse(url).scheme != "https":
        raise ValueError("OSM downloads require HTTPS")
    destination.parent.mkdir(parents=True, exist_ok=True)
    metadata_path = destination.with_suffix(".download.json")
    if destination.is_file() and metadata_path.is_file():
        metadata = json.loads(metadata_path.read_text())
        age = time.time() - metadata.get("downloadedAt", 0)
        if metadata.get("url") == url and 0 <= age < max_age_hours * 3600:
            return
    temporary = destination.with_suffix(".download.pbf")
    try:
        metadata = download(url, temporary, max_bytes=4 * 1024**3)
        # Fail before replacing a cached source if the download is an HTML error
        # document, truncated PBF, or some other invalid archive.
        subprocess.run(["osmium", "fileinfo", "--extended", str(temporary)], check=True, stdout=subprocess.DEVNULL)
        metadata.update({"url": url, "downloadedAt": time.time()})
        temporary.replace(destination)
        metadata_path.write_text(json.dumps(metadata, indent=2) + "\n")
    finally:
        temporary.unlink(missing_ok=True)


def artesp_url():
    with urllib.request.urlopen(ARTESP_PACKAGE, timeout=120) as response:
        payload = json.loads(response.read(4 * 1024 * 1024))
    if payload.get("success") is not True:
        raise ValueError("ARTESP package lookup failed")
    for resource in payload["result"]["resources"]:
        if resource.get("name", "").strip().lower() == "gtfs-artesp":
            url = resource.get("url", "")
            parsed = urlparse(url)
            if parsed.scheme == "https" and parsed.hostname == "dadosabertos.artesp.sp.gov.br":
                return url
    raise ValueError("ARTESP package has no approved GTFS resource")


def extract_archive(archive, destination):
    destination.mkdir()
    with zipfile.ZipFile(archive) as source:
        entries = source.infolist()
        if sum(entry.file_size for entry in entries) > MAX_EXTRACTED_BYTES:
            raise ValueError("GTFS archive exceeds the extraction limit")
        names = set()
        for entry in entries:
            path = PurePosixPath(entry.filename)
            if path.is_absolute() or ".." in path.parts or "\\" in entry.filename:
                raise ValueError("GTFS archive contains an unsafe path")
            if stat.S_ISLNK(entry.external_attr >> 16):
                raise ValueError("GTFS archive contains a symbolic link")
            if entry.is_dir() or path.suffix.lower() != ".txt":
                continue
            name = path.name.lower()
            if name in names:
                raise ValueError("GTFS archive contains duplicate filenames")
            names.add(name)
            with source.open(entry) as input_file, (destination / name).open("wb") as output:
                shutil.copyfileobj(input_file, output)


def rows(directory, filename):
    with (directory / filename).open(encoding="utf-8-sig", newline="") as source:
        yield from csv.DictReader(source)


def identifiers(directory, filename, field):
    result = set()
    for row in rows(directory, filename):
        value = row.get(field)
        if not value or value in result:
            raise ValueError(f"{filename} has a missing or duplicate {field}")
        result.add(value)
    if not result:
        raise ValueError(f"{filename} is empty")
    return result


def validate_feed(directory, today):
    for filename in ["agency.txt", "routes.txt", "stops.txt", "trips.txt", "stop_times.txt"]:
        if not (directory / filename).is_file():
            raise ValueError(f"GTFS is missing {filename}")
    routes = identifiers(directory, "routes.txt", "route_id")
    stops = identifiers(directory, "stops.txt", "stop_id")
    trips = identifiers(directory, "trips.txt", "trip_id")
    date = today.strftime("%Y%m%d")
    weekday = ("monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday")[today.weekday()]
    services = set()
    active = set()
    if (directory / "calendar.txt").exists():
        for row in rows(directory, "calendar.txt"):
            services.add(row["service_id"])
            if row["start_date"] <= date <= row["end_date"] and row[weekday] == "1":
                active.add(row["service_id"])
    if (directory / "calendar_dates.txt").exists():
        for row in rows(directory, "calendar_dates.txt"):
            services.add(row["service_id"])
            if row["date"] == date:
                if row["exception_type"] == "1":
                    active.add(row["service_id"])
                elif row["exception_type"] == "2":
                    active.discard(row["service_id"])
    active_trip_ids = set()
    for row in rows(directory, "trips.txt"):
        if row["route_id"] not in routes or row["service_id"] not in services:
            raise ValueError("GTFS trip references an unknown route or calendar service")
        if row["service_id"] in active:
            active_trip_ids.add(row["trip_id"])
    stop_time_counts = {}
    for row in rows(directory, "stop_times.txt"):
        if row["trip_id"] not in trips or row["stop_id"] not in stops:
            raise ValueError("GTFS stop time references an unknown trip or stop")
        trip_id = row["trip_id"]
        stop_time_counts[trip_id] = stop_time_counts.get(trip_id, 0) + 1
    usable = {trip_id for trip_id, count in stop_time_counts.items() if count >= 2}
    active_trips = len(active_trip_ids & usable)
    if active_trips == 0:
        raise ValueError("GTFS has no active trips with usable stop times on the import date")
    # ARTESP includes declaration-only trips. Nigiri already ignores trips with
    # fewer than two stop times; retain the source rows and report their count.
    result = {"serviceDate": today.isoformat(), "activeTrips": active_trips, "trips": len(trips),
              "tripsWithoutUsableStopTimes": len(trips - usable)}
    if (directory / "feed_info.txt").is_file():
        info = next(rows(directory, "feed_info.txt"), {})
        result["feedVersion"] = info.get("feed_version")
    return result


def preprocess_osm(source, destination):
    if destination.exists():
        raise ValueError("OSM output already exists; keep original inputs unchanged")
    destination.parent.mkdir(parents=True, exist_ok=True)
    temporary = destination.with_suffix(".tmp.osm.pbf")
    reader = subprocess.Popen(["osmium", "cat", str(source), "-f", "osm"], stdout=subprocess.PIPE)
    writer = subprocess.Popen(["osmium", "cat", "-F", "osm", "-o", str(temporary)], stdin=subprocess.PIPE)
    counts = {"inputVersion": "official-inputs-v1", "vehicleStopTagsRemoved": 0, "passengerPlatformTagsAdded": 0}
    try:
        writer.stdin.write(b'<osm version="0.6" generator="metro-routing-inputs">\n')
        parser = ET.iterparse(reader.stdout, events=("start", "end"))
        _, root = next(parser)
        for event, element in parser:
            if event != "end" or element.tag not in ("node", "way", "relation", "bounds"):
                continue
            tags = {tag.attrib["k"]: tag.attrib["v"] for tag in element.findall("tag")}
            for tag in list(element.findall("tag")):
                if tag.attrib["k"] == "public_transport" and tag.attrib["v"] == "stop_position":
                    element.remove(tag)
                    counts["vehicleStopTagsRemoved"] += 1
            if tags.get("railway") == "platform" and tags.get("public_transport") != "platform":
                ET.SubElement(element, "tag", {"k": "public_transport", "v": "platform"})
                counts["passengerPlatformTagsAdded"] += 1
            writer.stdin.write(ET.tostring(element, encoding="utf-8"))
            root.remove(element)
        writer.stdin.write(b"</osm>\n")
        writer.stdin.close()
        if reader.wait() != 0 or writer.wait() != 0:
            raise ValueError("OSM preprocessing failed")
        temporary.rename(destination)
        destination.with_suffix(".metadata.json").write_text(json.dumps(counts, indent=2) + "\n")
    finally:
        reader.stdout.close()
        for child in (reader, writer):
            if child.poll() is None:
                child.terminate()
            child.wait()
        temporary.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    download_parser = commands.add_parser("download")
    download_parser.add_argument("--feed", choices=["sptrans", "artesp"], required=True)
    download_parser.add_argument("--out", type=Path, required=True)
    osm_parser = commands.add_parser("osm")
    osm_parser.add_argument("--source", type=Path, required=True)
    osm_parser.add_argument("--out", type=Path, required=True)
    download_osm_parser = commands.add_parser("download-osm")
    download_osm_parser.add_argument("--url", required=True)
    download_osm_parser.add_argument("--out", type=Path, required=True)
    download_osm_parser.add_argument("--max-age-hours", type=float, default=168)
    args = parser.parse_args()
    if args.command == "osm":
        preprocess_osm(args.source, args.out)
        return
    if args.command == "download-osm":
        if not 1 <= args.max_age_hours <= 8760:
            raise ValueError("OSM cache age must be between 1 and 8760 hours")
        download_osm(args.url, args.out, args.max_age_hours)
        return
    if args.out.exists():
        raise ValueError("GTFS destination already exists")
    args.out.parent.mkdir(parents=True, exist_ok=True)
    archive = args.out.with_suffix(".zip")
    metadata = download(SPTRANS_URL if args.feed == "sptrans" else artesp_url(), archive)
    extract_archive(archive, args.out)
    metadata.update(validate_feed(args.out, datetime.datetime.now(ZoneInfo("America/Sao_Paulo")).date()))
    metadata["retrievedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    args.out.with_suffix(".json").write_text(json.dumps(metadata, indent=2) + "\n")
    archive.unlink()


if __name__ == "__main__":
    main()
