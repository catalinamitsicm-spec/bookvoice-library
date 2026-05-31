let books = [];
let currentBook = null;
let currentPageNumber = 1;
let currentPage = null;
let speaking = false;
let readingBook = false;
let pageSpeechChunks = [];
let pageSpeechChunkIndex = 0;
let pageSpeechNumber = null;
let speechPauseTimer = null;
const pageCache = new Map();

const $ = (id) => document.getElementById(id);

const fallbackTranslations = {
  revenge: "εκδίκηση",
  prison: "φυλακή",
  count: "κόμης / μετρώ",
  treasure: "θησαυρός",
  sailor: "ναύτης",
  island: "νησί",
  freedom: "ελευθερία",
  justice: "δικαιοσύνη",
  friend: "φίλος",
  enemy: "εχθρός",
  hope: "ελπίδα",
  fear: "φόβος",
  heart: "καρδιά",
  house: "σπίτι",
  night: "νύχτα",
  day: "μέρα",
  king: "βασιλιάς",
  letter: "γράμμα",
  ship: "πλοίο",
  money: "χρήματα",
};

const coverPairs = [
  ["#2f6f62", "#c99a3f"],
  ["#466a8f", "#a84f5f"],
  ["#5e6d45", "#d8a448"],
  ["#733f55", "#2f6f62"],
];

const femaleNames = [
  "mercedes", "mercédès", "haydee", "haydée", "valentine", "renee", "renée", "eugenie", "eugénie",
  "hermine", "julie", "louise", "madame", "mademoiselle", "mother", "daughter", "wife", "girl", "woman",
];

const maleNames = [
  "dantes", "dantès", "edmond", "fernand", "danglars", "caderousse", "villefort", "morrel", "noirtier",
  "faria", "abbe", "abbé", "count", "monte", "cristo", "maximilien", "albert", "franz", "louis",
  "father", "son", "man", "sir", "monsieur", "king", "captain",
];

const abbreviationTokens = [
  ["Mr.", "Mr<dot>"],
  ["Mrs.", "Mrs<dot>"],
  ["Ms.", "Ms<dot>"],
  ["Miss.", "Miss<dot>"],
  ["Dr.", "Dr<dot>"],
  ["Prof.", "Prof<dot>"],
  ["St.", "St<dot>"],
  ["M.", "M<dot>"],
  ["Mme.", "Mme<dot>"],
  ["Mlle.", "Mlle<dot>"],
];

async function api(path, options = {}) {
  const response = await fetch(path, options);
  if (!response.ok) {
    const message = await response.text();
    throw new Error(message || "Request failed");
  }
  return response.json();
}

async function loadBooks() {
  books = await api("/api/books");
  renderShelf();
}

async function uploadFiles(files) {
  $("screenTitle").textContent = "Ανεβάζω βιβλίο...";
  try {
    for (const file of files) {
      await uploadFileInChunks(file);
    }
    await loadBooks();
  } catch (error) {
    alert(`Δεν μπόρεσα να ανεβάσω το PDF: ${error.message}`);
  } finally {
    $("screenTitle").textContent = "Η βιβλιοθήκη μου";
  }
}

async function uploadFileInChunks(file) {
  const chunkSize = 32 * 1024;
  const total = Math.ceil(file.size / chunkSize);
  const uploadId = crypto.randomUUID();

  for (let index = 0; index < total; index += 1) {
    const start = index * chunkSize;
    const chunk = file.slice(start, Math.min(start + chunkSize, file.size));
    $("screenTitle").textContent = `Ανεβάζω ${index + 1}/${total}`;
    await api(
      `/api/upload-chunk?uploadId=${encodeURIComponent(uploadId)}&filename=${encodeURIComponent(file.name)}&index=${index}&total=${total}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/octet-stream" },
        body: chunk,
      }
    );
  }
}

async function loadSampleBook() {
  $("screenTitle").textContent = "Ετοιμάζω το δείγμα...";
  try {
    await api("/api/sample", { method: "POST" });
    await loadBooks();
  } catch (error) {
    alert(`Δεν μπόρεσα να φορτώσω το δείγμα: ${error.message}`);
  } finally {
    $("screenTitle").textContent = "Η βιβλιοθήκη μου";
  }
}

async function clearLibrary() {
  if (!confirm("Να διαγραφούν τα βιβλία από αυτή τη συσκευή;")) return;
  stopSpeech();
  await api("/api/clear", { method: "POST" });
  currentBook = null;
  pageCache.clear();
  await loadBooks();
}

function renderShelf() {
  $("emptyState").classList.toggle("hidden", books.length > 0);
  $("bookShelf").innerHTML = "";

  books.forEach((book, index) => {
    const [a, b] = coverPairs[index % coverPairs.length];
    const card = document.createElement("button");
    card.className = "book-card";
    card.type = "button";
    card.innerHTML = `
      <div class="cover" style="--cover-a:${a};--cover-b:${b}">
        <div class="cover-fallback">
          <strong>${escapeHtml(book.title)}</strong>
          <span>${book.originalPageCount} σελίδες PDF</span>
        </div>
      </div>
      <span class="book-meta">
        <strong>${escapeHtml(book.title)}</strong>
        <span>Ανάγνωση από σελίδα ${book.startPage}</span>
      </span>
    `;
    card.addEventListener("click", () => openBook(book.id));
    $("bookShelf").appendChild(card);
  });
}

async function openBook(id) {
  stopSpeech();
  pageCache.clear();
  currentBook = await api(`/api/book?id=${encodeURIComponent(id)}`);
  currentPageNumber = Math.max(1, Math.min(currentBook.currentPage || currentBook.startPage, currentBook.originalPageCount));

  $("shelfView").classList.add("hidden");
  $("readerView").classList.remove("hidden");
  $("backToShelf").classList.remove("hidden");
  $("screenTitle").textContent = "Αναγνώστης";
  $("bookTitle").textContent = currentBook.title;
  $("pageCount").textContent = `${currentBook.originalPageCount} σελ.`;
  renderToc();
  await renderCurrentPage();
}

async function loadPage(pageNumber) {
  const safeNumber = Math.max(1, Math.min(pageNumber, currentBook.originalPageCount));
  const key = `${currentBook.id}:${safeNumber}`;
  if (!pageCache.has(key)) {
    pageCache.set(
      key,
      await api(`/api/page?id=${encodeURIComponent(currentBook.id)}&number=${safeNumber}`)
    );
  }
  return pageCache.get(key);
}

function jumpToStoryStart() {
  if (!currentBook) return;
  stopSpeech();
  currentPageNumber = currentBook.startPage;
  renderCurrentPage();
}

function renderToc() {
  $("tocList").innerHTML = "";

  const storyItem = document.createElement("button");
  storyItem.className = "toc-item story-marker";
  storyItem.type = "button";
  storyItem.textContent = `Αρχή ιστορίας: σελίδα ${currentBook.startPage}`;
  storyItem.addEventListener("click", jumpToStoryStart);
  $("tocList").appendChild(storyItem);

  const chunkSize = Math.max(8, Math.ceil(currentBook.originalPageCount / 18));
  for (let page = 1; page <= currentBook.originalPageCount; page += chunkSize) {
    const end = Math.min(page + chunkSize - 1, currentBook.originalPageCount);
    const item = document.createElement("button");
    item.className = "toc-item";
    item.type = "button";
    item.textContent = page === end ? `Σελίδα ${page}` : `Σελίδες ${page}-${end}`;
    if (page <= currentBook.startPage && currentBook.startPage <= end) {
      item.textContent += " · αρχή";
    }
    item.dataset.page = page;
    item.dataset.end = end;
    item.addEventListener("click", async () => {
      stopSpeech();
      currentPageNumber = page;
      await renderCurrentPage();
    });
    $("tocList").appendChild(item);
  }
}

async function renderCurrentPage() {
  $("pageText").innerHTML = `<p class="page-empty">Φόρτωση σελίδας...</p>`;
  currentPage = await loadPage(currentPageNumber);
  $("pageText").innerHTML = renderBlocks(currentPage.blocks || [{ type: "paragraph", text: currentPage.text }]);
  $("pageStatus").textContent = `Σελίδα ${currentPage.number} από ${currentBook.originalPageCount}`;
  updateTocActive();
  saveProgress(currentPage.number);
}

function renderBlocks(blocks) {
  if (shouldShowPdfPage(blocks)) {
    return renderPdfPagePreview();
  }

  return blocks
    .map((block) => {
      const text = block.text || "";
      if (block.type === "heading") {
        return `<h2 class="page-heading">${wordify(text)}</h2>`;
      }
      if (block.type === "empty") {
        return renderPdfPagePreview();
      }
      return `<p class="page-paragraph">${wordify(text)}</p>`;
    })
    .join("");
}

function shouldShowPdfPage(blocks) {
  const text = blocks.map((block) => block.text || "").join(" ").trim();
  return !text || blocks.every((block) => block.type === "empty");
}

function renderPdfPagePreview() {
  return `
    <div class="pdf-page-preview" aria-label="Σελίδα χωρίς αναγνώσιμο κείμενο">
      <div class="blank-page-cover">
        <span>BookVoice</span>
        <strong>${escapeHtml(currentBook.title)}</strong>
        <em>Σελίδα ${currentPageNumber}</em>
      </div>
    </div>
  `;
}

function updateTocActive() {
  [...document.querySelectorAll(".toc-item[data-page]")].forEach((item) => {
    const start = Number(item.dataset.page);
    const end = Number(item.dataset.end);
    item.classList.toggle("active", currentPageNumber >= start && currentPageNumber <= end);
  });
}

async function saveProgress(pageNumber) {
  try {
    await api("/api/progress", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id: currentBook.id, currentPage: pageNumber }),
    });
  } catch {
    // Η ανάγνωση δεν πρέπει να σταματά αν δεν σωθεί προσωρινά η πρόοδος.
  }
}

async function nextPage() {
  if (!currentBook || currentPageNumber >= currentBook.originalPageCount) return false;
  currentPageNumber += 1;
  await renderCurrentPage();
  return true;
}

async function prevPage() {
  if (!currentBook || currentPageNumber <= 1) return;
  stopSpeech();
  currentPageNumber -= 1;
  await renderCurrentPage();
}

function currentPageIsBeforeStory() {
  return currentBook && currentPageNumber < currentBook.startPage;
}

async function readFromCurrentPage() {
  if (!currentBook) return;
  if (currentPageIsBeforeStory()) {
    currentPageNumber = currentBook.startPage;
    await renderCurrentPage();
  }
  readingBook = true;
  speaking = true;
  $("playPause").textContent = "Παύση";
  pageSpeechChunkIndex = 0;
  speakCurrentPage();
}

async function speakCurrentPage() {
  if (!readingBook || !currentBook) return;
  currentPage = currentPage || (await loadPage(currentPageNumber));
  if (pageSpeechNumber !== currentPageNumber) {
    pageSpeechChunks = blocksToSpeechChunks(currentPage.blocks || [{ text: currentPage.text }]);
    pageSpeechChunkIndex = 0;
    pageSpeechNumber = currentPageNumber;
  }
  const speechChunk = pageSpeechChunks[pageSpeechChunkIndex] || { text: "", role: "narrator" };
  const text = speechChunk.text || "";
  if (!text.trim()) {
    if (await nextPageForReading()) speakCurrentPage();
    else stopSpeech();
    return;
  }

  const utterance = new SpeechSynthesisUtterance(text);
  applyVoiceSettings(utterance, pageSpeechChunkIndex, speechChunk);
  utterance.onend = async () => {
    if (!readingBook) return;
    pageSpeechChunkIndex += 1;
    const delay = speechPauseDelay(text);
    if (pageSpeechChunkIndex < pageSpeechChunks.length) {
      queueNextSpeech(delay);
    } else if (await nextPageForReading()) {
      pageSpeechChunkIndex = 0;
      queueNextSpeech(Math.max(delay, 650));
    } else {
      stopSpeech();
    }
  };
  utterance.onerror = stopSpeech;
  speechSynthesis.cancel();
  speechSynthesis.speak(utterance);
}

function queueNextSpeech(delay) {
  window.clearTimeout(speechPauseTimer);
  speechPauseTimer = window.setTimeout(() => {
    speechPauseTimer = null;
    speakCurrentPage();
  }, delay);
}

async function nextPageForReading() {
  const moved = await nextPage();
  pageSpeechChunkIndex = 0;
  return moved;
}

function blocksToSpeechChunks(blocks) {
  const style = $("readingStyle").value;
  const chunks = blocks
    .filter((block) => block.type !== "empty")
    .map((block) => ({ text: block.type === "heading" ? `${block.text}.` : block.text, role: "narrator" }))
    .filter((chunk) => chunk.text && chunk.text.trim());

  if (style === "dramatic" || style === "audiobook") {
    return chunks.flatMap(splitForDramaticReading);
  }

  return chunks;
}

function splitForDramaticReading(chunk) {
  const protectedText = protectAbbreviations(chunk.text);
  const sentences = protectedText
    .replace(/([“"])/g, " $1")
    .split(/(?<=[.!?;:])\s+|(?=[“"])/)
    .map((sentence) => restoreAbbreviations(sentence.trim()))
    .filter(Boolean);
  const parts = [];

  for (const sentence of sentences) {
    const last = parts[parts.length - 1];
    const targetLength = $("readingStyle").value === "audiobook" ? 190 : 230;
    const startsDialogue = /^[“"]/.test(sentence);
    const endsDialogue = /[”"]$/.test(last || "");
    if (last && !startsDialogue && !endsDialogue && `${last} ${sentence}`.length < targetLength) {
      parts[parts.length - 1] = `${last} ${sentence}`;
    } else {
      parts.push(sentence);
    }
  }

  const textParts = parts.length ? parts : [chunk.text];
  return textParts.map((text) => ({ text, role: inferSpeechRole(text) }));
}

function applyVoiceSettings(utterance, chunkIndex, speechChunk) {
  const style = $("readingStyle").value;
  const baseRate = Number($("rateControl").value);
  const text = speechChunk.text;
  const role = speechChunk.role || "narrator";
  const dialogue = /(^|[\s])["“][^"”]+/.test(text) || /said|asked|replied|cried|whispered|answered/i.test(text);
  const question = /\?\s*$/.test(text);
  const exclamation = /!\s*$/.test(text);
  const rolePitch = role === "female" ? 1.1 : role === "male" ? 0.88 : 1;
  const settings = {
    natural: { rate: baseRate, pitch: 1, volume: 1 },
    audiobook: {
      rate: baseRate * (dialogue ? 0.84 : 0.78),
      pitch: role === "narrator" ? 0.98 : rolePitch + (question ? 0.08 : exclamation ? 0.12 : 0),
      volume: 1,
    },
    dramatic: {
      rate: baseRate * (dialogue ? 0.88 : 0.84),
      pitch: role === "narrator" ? 1.02 : rolePitch + (question ? 0.12 : exclamation ? 0.16 : 0),
      volume: 1,
    },
    calm: { rate: baseRate * 0.82, pitch: 0.95, volume: 0.95 },
  }[style];

  utterance.lang = "en-US";
  utterance.rate = Math.min(1.6, Math.max(0.55, settings.rate));
  utterance.pitch = Math.min(1.7, Math.max(0.4, settings.pitch));
  utterance.volume = settings.volume;

  const voice = chooseVoiceForRole(role);
  if (voice) {
    utterance.voice = voice;
    utterance.lang = voice.lang || "en-US";
  }
}

function inferSpeechRole(text) {
  const dialogue = /["“β€][^"”β€]+["”β€]?/.test(text) || /\b(said|asked|replied|cried|answered|whispered|murmured|exclaimed)\b/i.test(text);
  return dialogue ? "dialogue" : "narrator";

  const lower = ` ${text.toLowerCase()} `;
  const quoted = /["“][^"”]+["”]?/.test(text);
  if (!quoted && !/\b(said|asked|replied|cried|answered|whispered|murmured|exclaimed)\b/i.test(text)) {
    return "narrator";
  }

  const femaleScore = scoreRole(lower, femaleNames, [" she ", " her "], "female");
  const maleScore = scoreRole(lower, maleNames, [" he ", " his ", " him "], "male");
  if (femaleScore >= maleScore + 1) return "female";
  if (maleScore >= femaleScore + 1) return "male";
  return "narrator";
}

function scoreRole(text, names, pronouns, role) {
  let score = 0;
  for (const name of names) {
    const escaped = escapeRegExp(name);
    if (new RegExp(`\\b${escaped}\\b`, "i").test(text)) score += 2;
    if (new RegExp(`\\b(said|asked|replied|cried|answered|whispered|murmured|exclaimed)\\s+${escaped}\\b`, "i").test(text)) score += 6;
    if (new RegExp(`\\b${escaped}\\s+(said|asked|replied|cried|answered|whispered|murmured|exclaimed)\\b`, "i").test(text)) score += 6;
  }
  for (const pronoun of pronouns) {
    if (text.includes(pronoun)) score += 1;
  }
  if (role === "female" && /\b(she|her)\s+(said|asked|replied|cried|answered|whispered|murmured|exclaimed)\b/i.test(text)) score += 7;
  if (role === "female" && /\b(said|asked|replied|cried|answered|whispered|murmured|exclaimed)\s+(she|her)\b/i.test(text)) score += 7;
  if (role === "male" && /\b(he|him)\s+(said|asked|replied|cried|answered|whispered|murmured|exclaimed)\b/i.test(text)) score += 7;
  if (role === "male" && /\b(said|asked|replied|cried|answered|whispered|murmured|exclaimed)\s+(he|him)\b/i.test(text)) score += 7;
  return score;
}

function protectAbbreviations(text) {
  return abbreviationTokens.reduce((value, [abbr, token]) => value.replaceAll(abbr, token), text);
}

function restoreAbbreviations(text) {
  return abbreviationTokens.reduce((value, [abbr, token]) => value.replaceAll(token, abbr), text);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function chooseVoiceForRole(role) {
  if (role === "dialogue") return chooseDialogueVoice(chooseVoice($("voiceMode").value));

  if (role === "female") return chooseVoice("female");
  if (role === "male") return chooseVoice("male");
  return chooseVoice($("voiceMode").value);
}

function chooseDialogueVoice(narrator) {
  const selected = $("dialogueVoice")?.value;
  if (selected && selected !== "auto") {
    const exact = speechSynthesis.getVoices().find((voice) => voice.name === selected);
    if (exact) return exact;
  }

  const voices = speechSynthesis.getVoices().filter((voice) => /^en[-_]/i.test(voice.lang));
  if (!voices.length) return narrator;
  return voices.find((voice) => !narrator || voice.name !== narrator.name) || narrator || voices[0] || null;
}

function speechPauseDelay(text) {
  const style = $("readingStyle").value;
  if (style === "natural") return 120;
  if (style === "calm") return 280;

  const endsParagraph = /[.!?]["”']?$/.test(text);
  const dialogue = /(^|[\s])["“][^"”]+/.test(text);
  const dramaticBase = style === "audiobook" ? 420 : 320;
  if (/[!?]["”']?$/.test(text)) return dramaticBase + 260;
  if (dialogue) return dramaticBase + 160;
  return endsParagraph ? dramaticBase : dramaticBase - 120;
}

function chooseVoice(mode) {
  const voices = speechSynthesis.getVoices().filter((voice) => /^en[-_]/i.test(voice.lang));
  if (mode && mode !== "auto" && mode !== "female" && mode !== "male") {
    const exact = voices.find((voice) => voice.name === mode);
    if (exact) return exact;
  }
  if (!voices.length || mode === "auto") {
    return voices.find((voice) => voice.default) || voices[0] || null;
  }

  const femaleHints = ["female", "woman", "zira", "samantha", "susan", "victoria", "karen", "moira", "tessa", "serena", "aria", "jenny"];
  const maleHints = ["male", "man", "david", "mark", "daniel", "alex", "fred", "tom", "guy", "brian", "ryan"];
  const hints = mode === "female" ? femaleHints : maleHints;
  const match = voices.find((voice) => hints.some((hint) => voice.name.toLowerCase().includes(hint)));
  return match || voices.find((voice) => voice.default) || voices[0] || null;
}

function populateVoiceMenus() {
  const voices = speechSynthesis.getVoices().filter((voice) => /^en[-_]/i.test(voice.lang));
  const narratorSelect = $("voiceMode");
  const dialogueSelect = $("dialogueVoice");
  if (!narratorSelect || !dialogueSelect || !voices.length) return;

  const currentNarrator = narratorSelect.value || "auto";
  const currentDialogue = dialogueSelect.value || "auto";
  narratorSelect.innerHTML = `<option value="auto">Αυτόματη</option>`;
  dialogueSelect.innerHTML = `<option value="auto">Διαφορετική αυτόματα</option>`;

  voices.forEach((voice) => {
    const label = `${voice.name} (${voice.lang})`;
    narratorSelect.add(new Option(label, voice.name));
    dialogueSelect.add(new Option(label, voice.name));
  });

  narratorSelect.value = [...narratorSelect.options].some((option) => option.value === currentNarrator) ? currentNarrator : "auto";
  dialogueSelect.value = [...dialogueSelect.options].some((option) => option.value === currentDialogue) ? currentDialogue : "auto";
}

function pauseOrResumeSpeech() {
  if (!speaking) {
    readFromCurrentPage();
    return;
  }
  if (speechSynthesis.paused) {
    speechSynthesis.resume();
    $("playPause").textContent = "Παύση";
  } else {
    speechSynthesis.pause();
    $("playPause").textContent = "Συνέχεια";
  }
}

function stopSpeech() {
  readingBook = false;
  speaking = false;
  window.clearTimeout(speechPauseTimer);
  speechPauseTimer = null;
  pageSpeechChunks = [];
  pageSpeechChunkIndex = 0;
  pageSpeechNumber = null;
  speechSynthesis.cancel();
  $("playPause").textContent = "Ανάγνωση";
}

async function translateWord(word) {
  const clean = String(word).replace(/\s+/g, " ").trim();
  const dictionaryKey = clean.toLowerCase().replace(/[^a-z']/g, "");
  $("selectedWord").textContent = clean;
  $("translationText").textContent = "Μετάφραση...";
  $("translationPopup").classList.remove("hidden");

  if (fallbackTranslations[dictionaryKey]) {
    $("translationText").textContent = fallbackTranslations[dictionaryKey];
    return;
  }

  try {
    const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(clean)}&langpair=en|el`;
    const response = await fetch(url);
    const data = await response.json();
    $("translationText").textContent =
      data?.responseData?.translatedText || "Δεν βρέθηκε μετάφραση.";
  } catch {
    $("translationText").textContent = "Χρειάζεται σύνδεση internet για άγνωστες λέξεις.";
  }
}

function selectedReaderText() {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed) return "";
  const pageText = $("pageText");
  if (!pageText.contains(selection.anchorNode) || !pageText.contains(selection.focusNode)) return "";
  return selection.toString().trim();
}

function wordify(text) {
  return String(text)
    .split(/(\s+|[.,;:!?()[\]"“”‘’—-]+)/)
    .map((part) => {
      if (/^[A-Za-z][A-Za-z']*$/.test(part)) {
        return `<button class="word" type="button" data-word="${escapeHtml(part)}">${escapeHtml(part)}</button>`;
      }
      return escapeHtml(part);
    })
    .join("");
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => {
    return {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#039;",
    }[char];
  });
}

function bindEvents() {
  $("fileInput").addEventListener("change", async (event) => {
    const files = [...event.target.files];
    if (files.length) {
      await uploadFiles(files);
    }
    event.target.value = "";
  });

  $("loadSample").addEventListener("click", loadSampleBook);
  $("clearLibrary").addEventListener("click", clearLibrary);
  $("prevPage").addEventListener("click", prevPage);
  $("nextPage").addEventListener("click", () => {
    stopSpeech();
    nextPage();
  });
  $("nextPageBottom").addEventListener("click", () => {
    stopSpeech();
    nextPage();
  });
  $("jumpStory").addEventListener("click", jumpToStoryStart);
  $("playPause").addEventListener("click", pauseOrResumeSpeech);
  $("stopReading").addEventListener("click", stopSpeech);
  $("voiceMode").addEventListener("change", stopSpeech);
  $("dialogueVoice").addEventListener("change", stopSpeech);
  $("readingStyle").addEventListener("change", stopSpeech);
  $("toggleSettings").addEventListener("click", () => {
    const panel = $("voiceSettings");
    const expanded = panel.classList.toggle("hidden") === false;
    $("toggleSettings").setAttribute("aria-expanded", String(expanded));
  });
  speechSynthesis.addEventListener?.("voiceschanged", populateVoiceMenus);
  $("closeTranslation").addEventListener("click", () => $("translationPopup").classList.add("hidden"));

  $("backToShelf").addEventListener("click", () => {
    stopSpeech();
    $("readerView").classList.add("hidden");
    $("shelfView").classList.remove("hidden");
    $("backToShelf").classList.add("hidden");
    $("screenTitle").textContent = "Η βιβλιοθήκη μου";
  });

  $("pageText").addEventListener("click", (event) => {
    if (selectedReaderText()) return;
    const wordButton = event.target.closest(".word");
    if (!wordButton) return;
    document.querySelectorAll(".word.active").forEach((word) => word.classList.remove("active"));
    wordButton.classList.add("active");
    translateWord(wordButton.dataset.word);
  });

  $("pageText").addEventListener("mouseup", () => {
    const text = selectedReaderText();
    if (text.split(/\s+/).length > 1) {
      translateWord(text);
    }
  });

  $("pageText").addEventListener("touchend", () => {
    window.setTimeout(() => {
      const text = selectedReaderText();
      if (text.split(/\s+/).length > 1) {
        translateWord(text);
      }
    }, 250);
  });

  window.addEventListener("beforeunload", stopSpeech);
}

async function init() {
  bindEvents();
  populateVoiceMenus();
  await loadBooks();
}

init().catch((error) => {
  $("emptyState").innerHTML = `<h2>Δεν άνοιξε σωστά η εφαρμογή</h2><p>${escapeHtml(error.message)}</p>`;
});
