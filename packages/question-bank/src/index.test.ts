import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BOARD_COLUMNS } from "@family-party/game-core";
import { PACKS, catalog, isPictureUrl, selectQuestions, toGameQuestion, validatePack, type Pack, type PackQuestion } from "./index";
import { decodeUnityIntList, importUnityAsset } from "./unity";

describe("built-in packs", () => {
  it.each(PACKS.map((p) => [p.id, p] as const))("%s is valid", (_id, pack) => {
    expect(validatePack(pack)).toEqual([]);
  });

  it("question ids are unique across all packs", () => {
    const ids = PACKS.flatMap((p) => p.questions.map((q) => q.id));
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("the picture pack can fill a full board for up to 8 players, counting each picture once", () => {
    const pack = PACKS.find((p) => p.id === "imagenes")!;
    const pictures = new Map<string, Set<string>>();
    for (const q of pack.questions) pictures.set(q.category, (pictures.get(q.category) ?? new Set()).add(q.image!));
    expect([...pictures.values()].filter((s) => s.size >= 8).length).toBeGreaterThanOrEqual(BOARD_COLUMNS);
  });

  it("Clásico has no pictures and every Imágenes question has one that the web app serves", () => {
    expect(PACKS.find((p) => p.id === "clasico")!.questions.some((q) => q.image)).toBe(false);
    for (const q of PACKS.find((p) => p.id === "imagenes")!.questions) {
      expect(q.image, q.id).toMatch(/^\/pictures\/imagenes\/[a-z]+-\d{2}\.(jpg|png)$/);
      expect(() => readFileSync(new URL(`../../../apps/web/public${q.image}`, import.meta.url)), q.image).not.toThrow();
    }
  });

  it("the classic pack can fill a full board for up to 8 players", () => {
    const perCategory = catalog().find((p) => p.id === "clasico")!.categories;
    expect(perCategory.filter((c) => c.count >= 8).length).toBeGreaterThanOrEqual(BOARD_COLUMNS);
  });
});

describe("selectQuestions", () => {
  const pack: Pack = {
    id: "test",
    name: "Test",
    description: "",
    questions: [
      { id: "a", category: "Uno", text: "A", options: ["x", "y"], correct: [0], difficulty: 1, timeLimitSec: 20, stealable: true },
      { id: "b", category: "Dos", text: "B", options: ["x", "y"], correct: [0], difficulty: 1, timeLimitSec: 20, stealable: true },
      { id: "c", category: "Uno", text: "C", options: ["x", "y"], correct: [0], difficulty: 1, timeLimitSec: 20, stealable: true, hidden: true },
    ],
  };

  it("never includes hidden questions", () => {
    expect(selectQuestions({}, [pack]).map((q) => q.id)).toEqual(["a", "b"]);
  });

  it("filters by category", () => {
    expect(selectQuestions({ categories: ["Dos"] }, [pack]).map((q) => q.id)).toEqual(["b"]);
  });

  it("picks select exact (pack, category) pairs, even when names repeat across packs", () => {
    const other: Pack = { ...pack, id: "otro", questions: [{ ...pack.questions[0]!, id: "z" }] }; // also "Uno"
    expect(selectQuestions({ picks: [{ pack: "otro", category: "Uno" }] }, [pack, other]).map((q) => q.id)).toEqual(["z"]);
    expect(selectQuestions({ picks: [{ pack: "test", category: "Uno" }] }, [pack, other]).map((q) => q.id)).toEqual(["a"]);
  });

  it("filters by pack", () => {
    const other: Pack = { ...pack, id: "otro", questions: [{ ...pack.questions[0]!, id: "z" }] };
    expect(selectQuestions({ packs: ["otro"] }, [pack, other]).map((q) => q.id)).toEqual(["z"]);
  });

  it("converts seconds to milliseconds and keeps the points override", () => {
    const q = toGameQuestion({ ...pack.questions[0]!, timeLimitSec: 15, points: 250 });
    expect(q.timeLimitMs).toBe(15_000);
    expect(q.points).toBe(250);
  });
});

describe("catalog", () => {
  it("never leaks answers", () => {
    expect(JSON.stringify(catalog())).not.toMatch(/correct|options/);
  });
});

describe("Unity importer", () => {
  it("decodes packed little-endian int lists", () => {
    expect(decodeUnityIntList("00000000")).toEqual([0]);
    expect(decodeUnityIntList("03000000")).toEqual([3]);
    expect(decodeUnityIntList("0300000001000000")).toEqual([3, 1]);
  });

  it("converts a Unity asset (synthetic fixture with every real-world quirk)", () => {
    const text = readFileSync(new URL("./__fixtures__/QuestionBank.asset", import.meta.url), "utf8");
    const pack = importUnityAsset(text, { id: "importado", name: "Importado" });

    expect(validatePack(pack)).toEqual([]);
    expect(pack.questions).toHaveLength(2);

    const [club, avatar] = pack.questions;
    expect(club!.text).toBe("¿Cuándo se fundó el club de ajedrez del pueblo?"); // \xBF, \xE1, \xF3 decoded
    expect(club!.category).toBe("Familia");
    expect(club!.correct).toEqual([0]);
    expect(club!.difficulty).toBe(2);                                     // Unity's 0 = unset
    expect(club!.timeLimitSec).toBe(10);

    expect(avatar!.text).toContain("Avatar: The Last Airbender?");          // folded line joined
    expect(avatar!.options[avatar!.correct[0]!]).toBe("Obito Uchiha");
    expect(avatar!.points).toBe(200);
  });
});

describe("picture questions", () => {
  const base: PackQuestion = { id: "p", category: "Fotos", text: "¿Quién es?", options: ["x", "y"], correct: [0], difficulty: 1, timeLimitSec: 20, stealable: true };
  const packWith = (image?: unknown): Pack => ({
    id: "fotos",
    name: "Fotos",
    description: "",
    questions: [{ ...base, ...(image !== undefined && { image: image as string }) }],
  });

  it("questions without a picture stay text only", () => {
    expect(validatePack(packWith())).toEqual([]);
    expect(toGameQuestion(base).prompt).toEqual({ text: "¿Quién es?" });
  });

  it("a picture URL becomes the prompt's image", () => {
    expect(validatePack(packWith("https://example.com/abuela.jpg"))).toEqual([]);
    expect(validatePack(packWith("/pictures/abuela.png"))).toEqual([]);
    expect(toGameQuestion({ ...base, image: "https://example.com/abuela.jpg" }).prompt).toEqual({
      text: "¿Quién es?",
      media: { kind: "image", url: "https://example.com/abuela.jpg" },
    });
  });

  it.each(["javascript:alert(1)", "data:image/png;base64,AAAA", "//example.com/x.png", "http://example.com/x.png", "pictures/x.png", "", 42])(
    "rejects %j as a picture URL",
    (bad) => {
      expect(isPictureUrl(bad)).toBe(false);
      expect(validatePack(packWith(bad))).toEqual([expect.stringContaining("image must be")]);
    },
  );

  it("allows http only on localhost, for local testing", () => {
    expect(isPictureUrl("http://localhost:3000/pictures/x.png")).toBe(true);
  });
});
