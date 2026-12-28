import { describe, it, expect } from "vitest";
import { entriesClash, shiftsOverlap } from "./overlap";

const s = (date: string, start: string, end: string) => ({ date, start, end });

describe("shiftsOverlap", () => {
  it("is false for shifts on different days", () => {
    expect(shiftsOverlap(s("2026-07-05", "09:00", "17:00"), s("2026-07-06", "09:00", "17:00"))).toBe(false);
  });

  it("is true for same-day overlapping shifts", () => {
    expect(shiftsOverlap(s("2026-07-05", "09:00", "17:00"), s("2026-07-05", "16:00", "20:00"))).toBe(true);
  });

  it("is false for adjacent (touching) shifts", () => {
    expect(shiftsOverlap(s("2026-07-05", "09:00", "17:00"), s("2026-07-05", "17:00", "23:00"))).toBe(false);
  });

  it("detects an overnight shift bleeding into the next day", () => {
    expect(shiftsOverlap(s("2026-07-05", "23:00", "07:00"), s("2026-07-06", "06:00", "14:00"))).toBe(true);
  });
});

describe("entriesClash (многодневная запись со временем)", () => {
  const weekly = { date: "2026-08-10", endDate: "2026-08-16", start: "07:00", end: "16:00" };

  it("пересекается со сменой и отсутствием в середине недели, но не со свободной вечерней сменой", () => {
    expect(entriesClash(weekly, { date: "2026-08-12", start: "09:00", end: "18:00" })).toBe(true);
    expect(entriesClash(weekly, { date: "2026-08-12", start: null, end: null })).toBe(true);
    expect(entriesClash(weekly, { date: "2026-08-12", start: "17:00", end: "21:00" })).toBe(false);
  });
});
