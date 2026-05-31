from __future__ import annotations

import json
import os
import re
import shutil
import traceback
import uuid
from http import HTTPStatus
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from pypdf import PdfReader

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "bookvoice-data-v4"
PDFS = DATA / "pdfs"
UPLOADS = DATA / "uploads"
BOOKS = DATA / "books.json"
SAMPLE = ROOT / "alexandre-dumas_count-of-monte-cristo.pdf"


def ensure_data() -> None:
    PDFS.mkdir(parents=True, exist_ok=True)
    UPLOADS.mkdir(parents=True, exist_ok=True)
    if not BOOKS.exists():
        BOOKS.write_text("[]", encoding="utf-8")


def read_books() -> list[dict]:
    ensure_data()
    return json.loads(BOOKS.read_text(encoding="utf-8"))


def write_books(books: list[dict]) -> None:
    ensure_data()
    BOOKS.write_text(json.dumps(books, ensure_ascii=False, indent=2), encoding="utf-8")


def clean_text(text: str) -> str:
    text = text.replace("\u00a0", " ")
    text = re.sub(r"\b(A)\s+(s|t)\b", lambda m: m.group(1) + m.group(2), text, count=1)
    text = re.sub(r"\b(B)\s+(ut)\b", lambda m: m.group(1) + m.group(2), text, count=1)
    text = re.sub(r"\b(H)\s+(e)\b", lambda m: m.group(1) + m.group(2), text, count=1)
    text = re.sub(r"\b(I)\s+(n|t)\b", lambda m: m.group(1) + m.group(2), text, count=1)
    text = re.sub(r"\b(O)\s+(n)\b", lambda m: m.group(1) + m.group(2), text, count=1)
    text = re.sub(r"\b(S)\s+(he)\b", lambda m: m.group(1) + m.group(2), text, count=1)
    text = re.sub(r"\b(T)\s+(he|his)\b", lambda m: m.group(1) + m.group(2), text, count=1)
    text = re.sub(r"\b(W)\s+(hen)\b", lambda m: m.group(1) + m.group(2), text, count=1)
    text = re.sub(r"[ \t]+", " ", text)
    text = re.sub(r"\n{3,}", "\n\n", text)
    drop_caps = {
        "A s": "As",
        "A t": "At",
        "B ut": "But",
        "H e": "He",
        "I n": "In",
        "I t": "It",
        "O n": "On",
        "S he": "She",
        "T he": "The",
        "T his": "This",
        "W hen": "When",
    }
    for broken, fixed in drop_caps.items():
        text = re.sub(rf"\b{re.escape(broken)}\b", fixed, text, count=1)
    return text.strip()


def extract_page_text(page) -> str:
    return page.extract_text() or ""


def split_blocks(text: str) -> list[dict]:
    clean = clean_text(text)
    if not clean:
        return [{"type": "empty", "text": "Δεν βρέθηκε κείμενο σε αυτή τη σελίδα."}]

    lines = [line.strip() for line in clean.splitlines() if line.strip()]
    blocks: list[dict] = []
    index = 0

    if lines and is_heading_line(lines[0]):
        blocks.append({"type": "heading", "text": lines[0]})
        index = 1

    paragraph_lines: list[str] = []
    for line in lines[index:]:
        if is_heading_line(line) and len(line.split()) <= 9:
            if paragraph_lines:
                blocks.append({"type": "paragraph", "text": clean_paragraph(" ".join(paragraph_lines))})
                paragraph_lines = []
            blocks.append({"type": "heading", "text": line})
            continue
        paragraph_lines.append(line)
        if re.search(r"[.!?][\"'’”)]?$", line):
            blocks.append({"type": "paragraph", "text": clean_paragraph(" ".join(paragraph_lines))})
            paragraph_lines = []

    if paragraph_lines:
        blocks.append({"type": "paragraph", "text": clean_paragraph(" ".join(paragraph_lines))})

    return [block for block in blocks if block["text"].strip()]


def clean_paragraph(text: str) -> str:
    text = re.sub(r"\s+", " ", text).strip()
    text = re.sub(r"([a-z])- ([a-z])", r"\1\2", text)
    return text


def is_heading_line(line: str) -> bool:
    compact = line.strip()
    return bool(
        re.search(r"^(chapter|book|part)\s+([0-9ivxlc]+|one)\b", compact, re.I)
        or re.search(r"^\d{1,3}\.\s+[A-Z][A-Za-z'’ &:,-]{3,90}$", compact)
        or re.search(r"^[IVXLC]+\.\s+[A-Z][A-Za-z'’ &:,-]{3,90}$", compact)
    )


def is_readable_english(text: str) -> bool:
    compact = re.sub(r"\s+", " ", text or "").strip()
    if len(compact) < 120:
        return False
    letters = re.findall(r"[A-Za-z]", compact)
    words = re.findall(r"[A-Za-z]{2,}", compact)
    common = re.findall(
        r"\b(the|and|of|to|in|that|was|he|his|for|with|as|had|is|it|not|you|her|at|by)\b",
        compact,
        re.I,
    )
    non_ascii = re.findall(r"[^\x00-\x7F]", compact)
    return (
        len(letters) >= 80
        and len(words) >= 20
        and len(common) >= 3
        and len(letters) / len(compact) > 0.42
        and len("".join(words)) / max(len(letters), 1) > 0.72
        and len(non_ascii) / len(compact) < 0.16
    )


def is_front_matter(text: str) -> bool:
    compact = re.sub(r"\s+", " ", text or "").strip().lower()
    if not compact:
        return True
    front_terms = [
        "contents",
        "table of contents",
        "copyright",
        "first published",
        "ebook edition",
        "global grey",
        "isbn",
        "translator",
        "preface",
        "introduction",
    ]
    numbered_items = re.findall(r"\b\d{1,3}\.\s+[a-z]", compact)
    return any(term in compact for term in front_terms) or len(numbered_items) >= 8


def is_likely_book_start(text: str) -> bool:
    if not is_readable_english(text) or is_front_matter(text):
        return False
    compact = re.sub(r"\s+", " ", text or "").strip()
    beginning = compact[:260]
    chapter_start = bool(
        re.search(r"^(chapter|book|part)\s+(1|i|one)\b", beginning, re.I)
        or re.search(r"^1\.\s+[A-Z][A-Za-z'’ -]{3,80}\b", beginning)
        or re.search(r"^I\.\s+[A-Z][A-Za-z'’ -]{3,80}\b", beginning)
    )
    sentence_count = len([s for s in re.split(r"[.!?]", compact) if len(s.split()) > 8])
    narrative = bool(
        re.search(
            r"\b(on|in|at|when|as|the|a|an)\b.{20,}\b(said|was|were|had|came|went|looked|saw|found|asked|replied|cried)\b",
            compact,
            re.I,
        )
    )
    return chapter_start and (narrative or sentence_count >= 4)


def title_from_filename(filename: str) -> str:
    title = re.sub(r"[-_]+", " ", Path(filename).stem).strip().title()
    title = re.sub(r"^Alexandre Dumas\s+", "", title)
    return title


def title_from_text(text: str, fallback: str) -> str:
    for line in text.splitlines():
        line = line.strip()
        if re.search(r"^(chapter|book|part)\s+|^\d+\.\s+", line, re.I):
            continue
        if 4 <= len(line) <= 90 and re.search(r"[A-Za-z]", line):
            return line
    return title_from_filename(fallback)


def extract_single_page(pdf_path: Path, page_number: int) -> dict:
    reader = PdfReader(str(pdf_path))
    if page_number < 1 or page_number > len(reader.pages):
        raise IndexError("Page out of range")
    text = clean_text(extract_page_text(reader.pages[page_number - 1]))
    return {
        "number": page_number,
        "text": text,
        "blocks": split_blocks(text),
        "isReadable": is_readable_english(text),
        "isFrontMatter": is_front_matter(text),
    }


def extract_book(pdf_path: Path, original_name: str) -> dict:
    reader = PdfReader(str(pdf_path))
    start_index = 0
    first_readable_index = 0
    found_readable = False

    max_scan = min(len(reader.pages), 120)
    for index, page in enumerate(reader.pages[:max_scan]):
        text = clean_text(extract_page_text(page))
        if not found_readable and is_readable_english(text) and not is_front_matter(text):
            first_readable_index = index
            found_readable = True
        if is_likely_book_start(text):
            start_index = index
            break

    if start_index == 0 and found_readable:
        start_index = first_readable_index

    book_id = str(uuid.uuid4())
    start_page = start_index + 1
    return {
        "id": book_id,
        "title": title_from_filename(original_name),
        "fileName": original_name,
        "pdfPath": str(pdf_path.relative_to(ROOT)),
        "originalPageCount": len(reader.pages),
        "pageCount": len(reader.pages),
        "startPage": start_page,
        "currentPage": 1,
    }


def parse_pdf_upload(body: bytes, content_type: str) -> tuple[str, bytes]:
    boundary_match = re.search(r"boundary=(.+)", content_type)
    if not boundary_match:
        raise ValueError("Missing multipart boundary")
    boundary = boundary_match.group(1).strip().strip('"').encode("utf-8")
    delimiter = b"--" + boundary

    for part in body.split(delimiter):
        part = part.strip()
        if not part or part == b"--":
            continue
        if part.endswith(b"--"):
            part = part[:-2].strip()
        header_blob, separator, data = part.partition(b"\r\n\r\n")
        if not separator:
            continue
        headers = header_blob.decode("utf-8", errors="ignore")
        if 'name="file"' not in headers:
            continue
        filename_match = re.search(r'filename="([^"]+)"', headers)
        filename = filename_match.group(1) if filename_match else "uploaded.pdf"
        return filename, data.rstrip(b"\r\n")
    raise ValueError("No PDF uploaded")


def public_book(book: dict) -> dict:
    return {
        "id": book["id"],
        "title": book["title"],
        "fileName": book["fileName"],
        "originalPageCount": book["originalPageCount"],
        "pageCount": book["pageCount"],
        "startPage": book["startPage"],
        "currentPage": book.get("currentPage", book["startPage"]),
    }


class Handler(SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def log_message(self, format: str, *args) -> None:
        return

    def send_json(self, payload, status=HTTPStatus.OK) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self) -> None:
        parsed = urlparse(self.path)
        if parsed.path == "/api/books":
            self.send_json([public_book(book) for book in read_books()])
            return
        if parsed.path == "/api/book":
            book_id = parse_qs(parsed.query).get("id", [""])[0]
            for book in read_books():
                if book["id"] == book_id:
                    self.send_json(book)
                    return
            self.send_json({"error": "Book not found"}, HTTPStatus.NOT_FOUND)
            return
        if parsed.path == "/api/page":
            query = parse_qs(parsed.query)
            book_id = query.get("id", [""])[0]
            page_number = int(query.get("number", ["1"])[0])
            for book in read_books():
                if book["id"] == book_id:
                    page = extract_single_page(ROOT / book["pdfPath"], page_number)
                    self.send_json(page)
                    return
            self.send_json({"error": "Book not found"}, HTTPStatus.NOT_FOUND)
            return
        if parsed.path == "/api/pdf":
            query = parse_qs(parsed.query)
            book_id = query.get("id", [""])[0]
            for book in read_books():
                if book["id"] == book_id:
                    pdf_path = ROOT / book["pdfPath"]
                    body = pdf_path.read_bytes()
                    self.send_response(HTTPStatus.OK)
                    self.send_header("Content-Type", "application/pdf")
                    self.send_header("Content-Length", str(len(body)))
                    self.send_header("Cache-Control", "private, max-age=3600")
                    self.end_headers()
                    self.wfile.write(body)
                    return
            self.send_json({"error": "Book not found"}, HTTPStatus.NOT_FOUND)
            return
        super().do_GET()

    def do_POST(self) -> None:
        try:
            parsed = urlparse(self.path)
            if parsed.path == "/api/sample":
                self.add_sample()
                return
            if parsed.path == "/api/upload":
                self.upload()
                return
            if parsed.path == "/api/upload-chunk":
                self.upload_chunk()
                return
            if parsed.path == "/api/progress":
                self.progress()
                return
            if parsed.path == "/api/clear":
                write_books([])
                if PDFS.exists():
                    shutil.rmtree(PDFS)
                PDFS.mkdir(parents=True, exist_ok=True)
                self.send_json({"ok": True})
                return
            self.send_json({"error": "Unknown endpoint", "path": parsed.path}, HTTPStatus.NOT_FOUND)
        except Exception as error:
            self.send_json({"error": str(error), "trace": traceback.format_exc()}, HTTPStatus.INTERNAL_SERVER_ERROR)

    def add_sample(self) -> None:
        if not SAMPLE.exists():
            self.send_json({"error": "Sample PDF not found"}, HTTPStatus.NOT_FOUND)
            return
        books = read_books()
        for book in books:
            if book["fileName"] == SAMPLE.name:
                self.send_json(public_book(book))
                return
        ensure_data()
        target = PDFS / SAMPLE.name
        shutil.copyfile(SAMPLE, target)
        book = extract_book(target, SAMPLE.name)
        books.insert(0, book)
        write_books(books)
        self.send_json(public_book(book))

    def upload(self) -> None:
        ensure_data()
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)
        parsed = urlparse(self.path)
        content_type = self.headers.get("Content-Type", "")
        if content_type.startswith("application/pdf") or content_type.startswith("application/octet-stream"):
            filename = parse_qs(parsed.query).get("filename", ["uploaded.pdf"])[0]
            pdf_data = body
        else:
            try:
                filename, pdf_data = parse_pdf_upload(body, content_type)
            except ValueError as error:
                self.send_json({"error": str(error)}, HTTPStatus.BAD_REQUEST)
                return
        safe_name = re.sub(r"[^A-Za-z0-9_. -]", "_", Path(filename).name)
        target = PDFS / f"{uuid.uuid4()}-{safe_name}"
        with target.open("wb") as out:
            out.write(pdf_data)
        try:
            book = extract_book(target, safe_name)
        except Exception as error:
            target.unlink(missing_ok=True)
            self.send_json({"error": f"Το αρχείο δεν διαβάζεται σαν PDF: {error}"}, HTTPStatus.BAD_REQUEST)
            return
        books = read_books()
        books.insert(0, book)
        write_books(books)
        self.send_json(public_book(book))

    def upload_chunk(self) -> None:
        ensure_data()
        query = parse_qs(urlparse(self.path).query)
        upload_id = re.sub(r"[^A-Za-z0-9_-]", "_", query.get("uploadId", ["upload"])[0])
        filename = query.get("filename", ["uploaded.pdf"])[0]
        index = int(query.get("index", ["0"])[0])
        total = int(query.get("total", ["1"])[0])
        length = int(self.headers.get("Content-Length", "0"))
        body = self.rfile.read(length)

        temp_path = UPLOADS / f"{upload_id}.part"
        mode = "wb" if index == 0 else "ab"
        with temp_path.open(mode) as out:
            out.write(body)

        if index + 1 < total:
            self.send_json({"ok": True, "done": False})
            return

        safe_name = re.sub(r"[^A-Za-z0-9_. -]", "_", Path(filename).name)
        target = PDFS / f"{uuid.uuid4()}-{safe_name}"
        shutil.move(str(temp_path), target)
        try:
            book = extract_book(target, safe_name)
        except Exception as error:
            target.unlink(missing_ok=True)
            self.send_json({"error": f"Το αρχείο δεν διαβάζεται σαν PDF: {error}"}, HTTPStatus.BAD_REQUEST)
            return
        books = read_books()
        books.insert(0, book)
        write_books(books)
        self.send_json({**public_book(book), "done": True})

    def progress(self) -> None:
        length = int(self.headers.get("Content-Length", "0"))
        payload = json.loads(self.rfile.read(length).decode("utf-8") or "{}")
        books = read_books()
        for book in books:
            if book["id"] == payload.get("id"):
                book["currentPage"] = int(payload.get("currentPage", book["startPage"]))
                write_books(books)
                self.send_json({"ok": True})
                return
        self.send_json({"error": "Book not found"}, HTTPStatus.NOT_FOUND)


def main() -> None:
    ensure_data()
    os.chdir(ROOT)
    host = os.environ.get("HOST", "127.0.0.1")
    port = int(os.environ.get("PORT", "8765"))
    server = ThreadingHTTPServer((host, port), Handler)
    server.serve_forever()


if __name__ == "__main__":
    main()
