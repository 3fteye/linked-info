import { invoke, isTauri } from "@tauri-apps/api/core";

export interface ImportedTextDocument {
  name: string;
  text: string;
}

function chooseBrowserFile(accept: string): Promise<ImportedTextDocument | null> {
  return new Promise((resolve, reject) => {
    const input = document.createElement("input");
    input.accept = accept;
    input.hidden = true;
    input.type = "file";
    let settled = false;
    const finish = (value: ImportedTextDocument | null, failed = false) => {
      if (settled) return;
      settled = true;
      input.remove();
      if (failed) reject(new Error("document_read_failed"));
      else resolve(value);
    };
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (file === undefined) return finish(null);
      void file.text().then(
        (text) => finish({ name: file.name, text }),
        () => finish(null, true),
      );
    }, { once: true });
    input.addEventListener("cancel", () => finish(null), { once: true });
    document.body.append(input);
    input.click();
  });
}

export async function importTextDocument(): Promise<ImportedTextDocument | null> {
  return isTauri()
    ? invoke<ImportedTextDocument | null>("import_text_document")
    : chooseBrowserFile(".txt,.md,.markdown,text/plain,text/markdown");
}

export async function importDocumentDraft(): Promise<ImportedTextDocument | null> {
  return isTauri()
    ? invoke<ImportedTextDocument | null>("import_document_draft")
    : chooseBrowserFile(".json,application/json");
}
