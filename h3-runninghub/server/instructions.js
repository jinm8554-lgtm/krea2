import { randomUUID } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { initialInstruction } from "../../instruction-inbox-seed.js";
import { DATA_DIR } from "./store.js";

const file = path.join(DATA_DIR, "instructions.json");
const initial = {
  categories: ["人物资产"],
  entries: [{ ...initialInstruction, category: "人物资产" }],
  selectedId: initialInstruction.id,
};
let pendingWrite = Promise.resolve();

function validText(value, limit) {
  return typeof value === "string" && value.length <= limit && Boolean(value.trim());
}

export function validateInstructions(input) {
  if (!Array.isArray(input?.categories) || input.categories.length > 1000 ||
      !input.categories.every(category => validText(category, 80)) ||
      !Array.isArray(input.entries) || input.entries.length > 5000) return null;

  const categories = new Set(input.categories.map(category => category.trim()));
  const ids = new Set();
  const entries = [];
  for (const entry of input.entries) {
    if (!validText(entry?.id, 100) || ids.has(entry.id) ||
        !validText(entry.name, 80) || typeof entry.body !== "string" || !entry.body.trim() ||
        typeof entry.category !== "string" || (entry.category && !categories.has(entry.category))) return null;
    ids.add(entry.id);
    entries.push({ id: entry.id, name: entry.name.trim(), body: entry.body, category: entry.category });
  }
  const selectedId = input.selectedId || null;
  if (selectedId !== null && !ids.has(selectedId)) return null;
  return { categories: [...categories], entries, selectedId };
}

export async function loadInstructions() {
  try {
    const stored = JSON.parse(await fs.readFile(file, "utf8"));
    const library = validateInstructions(stored.library);
    if (!library || !validText(stored.revision, 100)) throw new Error("指令库文件格式有误");
    return { revision: stored.revision, library };
  } catch (error) {
    if (error.code === "ENOENT") return { revision: "0", library: initial };
    throw error;
  }
}

export function storeInstructions(revision, library) {
  const operation = pendingWrite.then(async () => {
    const current = await loadInstructions();
    if (current.revision !== revision) return null;

    const next = { revision: randomUUID(), library };
    const temporary = `${file}.${next.revision}.tmp`;
    try {
      await fs.writeFile(temporary, JSON.stringify(next), { mode: 0o600, flag: "wx" });
      await fs.rename(temporary, file);
    } finally {
      await fs.rm(temporary, { force: true }).catch(() => {});
    }
    return next;
  });
  pendingWrite = operation.catch(() => {});
  return operation;
}
