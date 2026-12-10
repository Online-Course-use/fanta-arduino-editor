"""Index public AVR declarations using Arduino's ctags and checksum-verified CLI archives.

python tools/index/generate.py --data <Arduino15> --ctags <arduino-ctags> [--download]
Missing archives can be read from Arduino's HTTPS release registry without installing them.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path, PurePosixPath
import re
import subprocess
import tarfile
import tempfile
from urllib.request import urlopen
import zipfile

ROOT = Path(__file__).resolve().parents[2]
IMAGE = ROOT / "compiler/image"
CORE_LIBRARIES = {"Wire", "SPI", "EEPROM", "SoftwareSerial"}


def archive(release, category, args):
    cached = args.data / "staging" / category / release["archiveFileName"]
    if cached.exists():
        data = cached.read_bytes()
    elif args.download and release["url"].startswith("https://downloads.arduino.cc/"):
        with urlopen(release["url"], timeout=60) as response:
            data = response.read()
    else:
        raise ValueError(f"Missing official archive: {cached.name} (use --download)")
    if "SHA-256:" + hashlib.sha256(data).hexdigest() != release["checksum"]:
        raise ValueError(f"Checksum mismatch: {cached.name}")
    return io.BytesIO(data)


def index_headers(headers, ctags):
    symbols = []
    with tempfile.TemporaryDirectory() as work:
        root = Path(work)
        for path, content in headers.items():
            target = root / path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(content)
        command = [ctags, "--options=NONE", "--language-force=C++", "--c++-kinds=+px",
                   "--fields=+KniaS", "--sort=no", "-n", "-f", "-", "-L", "-"]
        result = subprocess.run(command, cwd=work, input="\n".join(sorted(headers)) + "\n",
                                capture_output=True, text=True, encoding="utf-8", errors="replace", check=True)
        for row in result.stdout.splitlines():
            name, path, _, kind, *fields = row.split("\t")
            attrs = dict(field.split(":", 1) for field in fields if ":" in field)
            if attrs.get("access", "public") != "public" or not re.fullmatch(r"[A-Za-z]\w*", name):
                continue
            owner = attrs.get("class", attrs.get("struct"))
            if owner and "access" not in attrs:
                continue  # An out-of-class definition does not establish public visibility.
            if kind not in {"prototype", "function", "class", "struct", "externvar", "variable", "macro", "enumerator", "typedef"}:
                continue
            if kind == "macro" and path != "cores/arduino/Arduino.h" and path != "variants/standard/pins_arduino.h":
                continue
            if path == "cores/arduino/HardwareSerial.h" and re.fullmatch(r"Serial[1-3]", name):
                continue  # The Uno R3 has one hardware UART.
            if path == "variants/standard/pins_arduino.h" and name in {"A6", "A7"}:
                continue
            entry = dict(name=name, file=path.replace("\\", "/"), line=int(attrs["line"]))
            entry["kind"] = {"prototype": "function", "struct": "class", "externvar": "variable"}.get(kind, kind)
            if owner == name and entry["kind"] == "function":
                entry["kind"] = "constructor"
            if owner:
                entry["owner"] = owner
            if "signature" in attrs:
                entry["args"] = attrs["signature"]
            if attrs.get("inherits"):
                entry["bases"] = re.findall(r"\b[A-Za-z_]\w*\b", attrs["inherits"])
            source = headers[entry["file"]].decode(errors="replace").splitlines()[entry["line"] - 1]
            if entry["kind"] == "variable":
                match = re.search(r"\b(\w+)\s+[*&]?\s*" + re.escape(name) + r"\b", source)
                if match:
                    entry["type"] = match[1]
            if entry["kind"] == "function":
                prefix = re.split(r"\b" + re.escape(name) + r"\s*\(", source, maxsplit=1)
                if len(prefix) == 2:
                    result_type = re.sub(r"\b(?:static|inline|virtual|extern|explicit)\s+", "", prefix[0]).strip()
                    if re.fullmatch(r"[\w\s:*&<>]+", result_type):
                        entry["type"] = result_type
            symbols.append(entry)
    return symbols


def relative(name):
    path = PurePosixPath(name)
    if path.is_absolute() or ".." in path.parts or "\\" in name or ":" in name:
        raise ValueError("Invalid archive path")
    return "/".join(path.parts[1:])


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--data", type=Path, required=True)
    parser.add_argument("--ctags", required=True)
    parser.add_argument("--download", action="store_true")
    args = parser.parse_args()
    version = re.search(r"ARDUINO_AVR_VERSION=([\d.]+)", (IMAGE / "Dockerfile").read_text())[1]
    packages = json.loads((args.data / "package_index.json").read_bytes())["packages"]
    platforms = next(p["platforms"] for p in packages if p["name"] == "arduino")
    core = next(p for p in platforms if p["architecture"] == "avr" and p["version"] == version)
    core_headers = {}
    with tarfile.open(fileobj=archive(core, "packages", args)) as tar:
        for item in tar:
            path = relative(item.name)
            if not item.isfile() or not path.endswith((".h", ".hpp")):
                continue
            if (re.fullmatch(r"cores/arduino/(?:Arduino|Client|HardwareSerial|IPAddress|Print|Printable|Server|Stream|Udp|WCharacter|WString)\.h", path)
                    or path == "variants/standard/pins_arduino.h"
                    or any(path == f"libraries/{lib}/src/{lib}.h" for lib in CORE_LIBRARIES)):
                core_headers[path] = tar.extractfile(item).read()
    table = {"Arduino AVR": {"version": version, "symbols": index_headers(core_headers, args.ctags)}}
    releases = json.loads((args.data / "library_index.json").read_bytes())["libraries"]
    for row in (IMAGE / "libraries.txt").read_text().splitlines():
        name, version, public_header = row.split("|")
        release = next(lib for lib in releases if lib["name"] == name and lib["version"] == version)
        headers = {}
        with zipfile.ZipFile(archive(release, "libraries", args)) as zipped:
            for entry in zipped.namelist():
                path = relative(entry)
                if path.endswith((".h", ".hpp")) and PurePosixPath(path).parent.as_posix() in {".", "src", "src/avr"}:
                    headers[path] = zipped.read(entry)
        if not any(PurePosixPath(p).name == public_header for p in headers):
            raise ValueError(f"Missing public header: {name}")
        table[name] = {"version": version, "symbols": index_headers(headers, args.ctags)}
    dest = ROOT / "src/editor/api-index.json"
    dest.write_text(json.dumps(table, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n")
    print(", ".join(f"{name}: {len(group['symbols'])}" for name, group in table.items()))


if __name__ == "__main__":
    main()
